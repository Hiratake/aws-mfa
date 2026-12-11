#!/usr/bin/env node

import { readFileSync, writeFileSync } from 'node:fs'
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
  case 'configure get':
    if (args[0] !== 'region') throw new Error('Unexpected AWS setting.')
    console.log('ap-northeast-3')
    break
  case 'sts get-session-token': {
    const regionIndex = args.indexOf('--region')
    writeFileSync(
      'sts-called',
      regionIndex === -1
        ? ''
        : args.slice(regionIndex, regionIndex + 2).join(' '),
    )
    if (process.env.AWS_MFA_TEST_FAILURE === 'sts') {
      console.error(args[args.indexOf('--token-code') + 1])
      console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
      break
    }
    console.log(process.env.AWS_MFA_TEST_CREDENTIALS)
    break
  }
  case 'configure set': {
    const [key, value, , profile] = args
    if (
      process.env.AWS_MFA_TEST_FAILURE === 'save' &&
      key === 'aws_secret_access_key'
    ) {
      console.error(process.env.AWS_MFA_TEST_CREDENTIALS)
      process.exitCode = 42
    } else if (key.startsWith('aws_')) {
      const file = process.env.AWS_SHARED_CREDENTIALS_FILE
      if (!file) throw new Error('Missing test credentials file.')
      const sections = readFileSync(file, 'utf8').split(/(?=^\[)/m)
      const index = sections.findIndex((section) =>
        section.startsWith(`[${profile}]\n`),
      )
      sections[index] = sections[index].replace(
        new RegExp(`^${key} = .*$`, 'm'),
        `${key} = ${value}`,
      )
      writeFileSync(file, sections.join(''))
    }
    break
  }
  default:
    console.error('Unexpected AWS command.')
    process.exitCode = 2
}
