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

switch (`${command} ${subcommand}`) {
  case 'configure list-profiles':
    console.log(process.env.AWS_MFA_TEST_PROFILE)
    break
  case 'configure get':
    if (args[0] !== 'region') throw new Error('Unexpected AWS setting.')
    console.log('ap-northeast-3')
    break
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
  case 'configure set': {
    writeFileSync('settings-written', '')
    const [key] = args
    if (process.env.AWS_MFA_TEST_FAILURE === 'save' && key === 'output') {
      console.error(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
    } else if (key !== 'region' && key !== 'output') {
      throw new Error('Unexpected AWS setting.')
    }
    break
  }
  default:
    console.error('Unexpected AWS command.')
    process.exitCode = 2
}
