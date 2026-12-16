#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'

/** CLI が実行した AWS コマンドとサブコマンド */
const [command, subcommand, ...args] =
  process.platform === 'win32'
    ? [basename(process.argv[1]), ...process.argv.slice(2)]
    : process.argv.slice(2)

/** 子プロセスの引数に架空の一時認証情報が含まれた場合は失敗する */
const { AccessKeyId, SecretAccessKey, SessionToken } = JSON.parse(
  process.env.AWS_MFA_TEST_CREDENTIALS ?? '{}',
)
if (
  [AccessKeyId, SecretAccessKey, SessionToken].some(
    (value) =>
      typeof value === 'string' && args.some((arg) => arg.includes(value)),
  )
) {
  console.error('Unexpected credentials in child process arguments.')
  process.exit(43)
}

/**
 * テスト用の設定ファイルから、対象セクションとキーの位置を探す
 * @param {string[]} lines 設定ファイルの行
 * @param {string} profile 対象のプロファイル名
 * @param {string} key 対象の設定名
 */
const findSetting = (lines, profile, key) => {
  const section = profile === 'default' ? '[default]' : `[profile ${profile}]`
  const start = lines.findIndex((line) => line.trim() === section)
  if (start === -1) return { section, start, end: lines.length, index: -1 }
  const next = lines.findIndex(
    (line, index) => index > start && line.trimStart().startsWith('['),
  )
  const end = next === -1 ? lines.length : next
  const index = lines.findIndex(
    (line, index) =>
      index > start &&
      index < end &&
      line.includes('=') &&
      line.split('=', 1)[0].trim() === key,
  )
  return { section, start, end, index }
}

switch (`${command} ${subcommand}`) {
  case 'configure list-profiles': {
    const {
      AWS_CONFIG_FILE,
      AWS_SHARED_CREDENTIALS_FILE,
      AWS_MFA_TEST_PROFILE,
    } = process.env
    if (AWS_MFA_TEST_PROFILE !== undefined) {
      console.log(AWS_MFA_TEST_PROFILE)
      break
    }
    if (!AWS_CONFIG_FILE || !AWS_SHARED_CREDENTIALS_FILE)
      throw new Error('Expected profile files.')
    const config = readFileSync(AWS_CONFIG_FILE, 'utf8')
    const credentials = readFileSync(AWS_SHARED_CREDENTIALS_FILE, 'utf8')
    for (const [, profile] of config.matchAll(/^\[profile ([^\r\n\]]+)\]/gm))
      console.log(profile)
    for (const [, profile] of credentials.matchAll(/^\[([^\r\n\]]+)\]/gm))
      console.log(profile)
    break
  }
  case 'sts get-session-token': {
    const tokenArgument = args[args.indexOf('--token-code') + 1]
    if (!tokenArgument?.startsWith('file://'))
      throw new Error('Expected an MFA code file.')
    const codeFile = tokenArgument.slice('file://'.length)
    const code = readFileSync(codeFile, 'utf8')
    if (args.some((arg) => arg.includes(code)))
      throw new Error('Unexpected MFA code in child process arguments.')
    writeFileSync('sts-code-file', codeFile)
    writeFileSync(
      'sts-mfa-args',
      JSON.stringify([args[args.indexOf('--serial-number') + 1], code]),
    )
    const regionIndex = args.indexOf('--region')
    writeFileSync(
      'sts-called',
      regionIndex === -1
        ? ''
        : args.slice(regionIndex, regionIndex + 2).join(' '),
    )
    if (process.env.AWS_MFA_TEST_FAILURE === 'sts') {
      console.error(code)
      console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
      break
    }
    console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
    break
  }
  case 'configure get':
  case 'configure set': {
    const [key] = args
    const profileFlag = args.indexOf('--profile')
    const profile = profileFlag === -1 ? undefined : args[profileFlag + 1]
    const file = process.env.AWS_CONFIG_FILE
    if (!file || !profile) throw new Error('Unexpected AWS setting.')

    const config = readFileSync(file, 'utf8')
    const lines = config.split(/(?<=\n)/).filter(Boolean)
    const { section, start, end, index } = findSetting(lines, profile, key)
    if (subcommand === 'get') {
      if (
        process.env.AWS_MFA_TEST_FAILURE === 'destination-read' &&
        profile.endsWith('-mfa')
      ) {
        console.error('Cannot read example-setting-value.')
        process.exitCode = 1
      } else if (index === -1) process.exitCode = 1
      else console.log(lines[index].slice(lines[index].indexOf('=') + 1).trim())
      break
    }

    if (key !== 'region' && key !== 'output')
      throw new Error('Unexpected AWS setting.')
    writeFileSync('settings-written', '')
    if (process.env.AWS_MFA_TEST_FAILURE === 'save' && key === 'output') {
      writeFileSync('config-before-output-failure', config)
      console.error(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
      break
    }

    const newline = config.includes('\r\n') ? '\r\n' : '\n'
    const setting = `${key} = ${args[1]}${newline}`
    if (index !== -1) lines[index] = setting
    else if (start === -1) {
      if (config && !config.endsWith('\n')) lines.push(newline)
      if (config) lines.push(newline)
      lines.push(section + newline, setting)
    } else {
      if (!lines[end - 1].endsWith('\n')) lines[end - 1] += newline
      lines.splice(end, 0, setting)
    }
    writeFileSync(file, lines.join(''))
    break
  }
  default:
    console.error('Unexpected AWS command.')
    process.exitCode = 2
}
