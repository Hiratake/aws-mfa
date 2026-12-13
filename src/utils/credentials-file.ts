import { readFile, writeFile } from 'node:fs/promises'

/** 作業用ファイルの対象プロファイルに一時認証情報を反映する */
export const writeProfileCredentials = async (
  file: string,
  profile: string,
  values: Record<
    'aws_access_key_id' | 'aws_secret_access_key' | 'aws_session_token',
    string
  >,
) => {
  if (
    [profile, ...Object.values(values)].some((value) => /[\r\n\0]/.test(value))
  ) {
    throw new Error('Invalid AWS profile name or temporary credentials.')
  }
  // 既存のコメントや他プロファイルのバイト列をそのまま保持する
  const source = await readFile(file, 'latin1')
  const sectionName = Buffer.from(profile).toString('latin1')
  const newline = source.includes('\r\n') ? '\r\n' : '\n'
  const remaining = new Map(
    Object.entries(values).map(([key, value]) => [
      key,
      Buffer.from(value).toString('latin1'),
    ]),
  )
  const output: string[] = []
  let inProfile = false
  let found = false
  let indent = Infinity
  let replacing = false

  /** 未登録のキーを対象セクションの末尾に追記する */
  const appendCredentials = () => {
    if (remaining.size && output.length && !output.at(-1)?.endsWith('\n')) {
      output.push(newline)
    }
    for (const [key, value] of remaining)
      output.push(`${key} = ${value}${newline}`)
    remaining.clear()
  }

  for (const line of source.split(/(?<=\n)/).filter(Boolean)) {
    const text = line.trim()
    if (!text || /^[#;]/.test(text)) {
      output.push(line)
      continue
    }
    const nextIndent = line.search(/\S/)
    if (nextIndent > indent) {
      // 置き換えた値に続く字下げ行も、古い値の一部として除く
      if (!replacing) output.push(line)
      continue
    }
    indent = nextIndent
    replacing = false
    const header = /^\[(.+)\]/.exec(text)?.[1]
    if (header !== undefined) {
      if (inProfile) appendCredentials()
      inProfile = header === sectionName
      found ||= inProfile
      indent = Infinity
      output.push(line)
      continue
    }
    const entry = inProfile && /^([ \t]*([^:=]+?)\s*[:=][ \t]*)/.exec(line)
    const key = entry ? entry[2].toLowerCase() : ''
    const value = remaining.get(key)
    if (entry && value !== undefined) {
      const ending = /\r?\n$/.exec(line)?.[0] ?? ''
      output.push(entry[1] + value + ending)
      remaining.delete(key)
      replacing = true
    } else {
      output.push(line)
    }
  }

  if (!found) {
    if (source && !source.endsWith('\n')) output.push(newline)
    output.push(`[${sectionName}]${newline}`)
  }
  appendCredentials()
  await writeFile(file, output.join(''), 'latin1')
}
