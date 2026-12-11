#!/usr/bin/env node

import { writeFileSync } from 'node:fs'
import { basename } from 'node:path'

/** CLI が実行した AWS コマンドとサブコマンド */
const [command, subcommand, ...args] =
  process.platform === 'win32'
    ? [basename(process.argv[1]), ...process.argv.slice(2)]
    : process.argv.slice(2)

switch (`${command} ${subcommand}`) {
  case 'configure list-profiles':
    console.log(process.env.AWS_MFA_TEST_PROFILE)
    break
  case 'sts get-session-token':
    writeFileSync('sts-called', '')
    if (process.env.AWS_MFA_TEST_FAILURE === 'sts') {
      console.error(args[args.indexOf('--token-code') + 1])
      console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
      break
    }
    console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
    break
  case 'configure set':
    if (process.env.AWS_MFA_TEST_FAILURE === 'save') {
      console.error(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
    }
    break
  default:
    console.error('Unexpected AWS command.')
    process.exitCode = 2
}
