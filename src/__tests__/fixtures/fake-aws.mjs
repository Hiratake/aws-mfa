#!/usr/bin/env node

import { writeFileSync } from 'node:fs'

/** CLI が実行した AWS コマンドとサブコマンド */
const [command, subcommand] = process.argv.slice(2)

switch (`${command} ${subcommand}`) {
  case 'configure list-profiles':
    console.log(process.env.AWS_MFA_TEST_PROFILE)
    break
  case 'sts get-session-token':
    writeFileSync('sts-called', '')
    if (process.env.AWS_MFA_TEST_REJECT_AUTHENTICATION === '1') {
      console.error('MFA authentication rejected.')
      process.exitCode = 42
      break
    }
    console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
    break
  case 'configure set':
    break
  default:
    console.error('Unexpected AWS command.')
    process.exitCode = 2
}
