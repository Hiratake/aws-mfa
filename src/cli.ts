#!/usr/bin/env node
import { defineCommand, runMain } from 'citty'
import { consola } from 'consola'
import { description, name, version } from '../package.json'
import {
  InteractiveInputRequiredError,
  mfaWithCleanupStatus,
  ProfileSelectionError,
} from './mfa'
import { DestinationProfileConflictError } from './utils/credentials'

const main = defineCommand({
  meta: {
    name: name.replace(/^@[a-zA-Z0-9-]+\//, ''),
    description,
    version,
  },
  args: {
    profile: {
      type: 'string',
      description: 'Use a specific AWS profile.',
      default: '',
      alias: 'p',
    },
    region: {
      type: 'string',
      description: 'Use this AWS region for STS and the generated profile.',
      default: '',
    },
    serialNumber: {
      type: 'string',
      description: 'Use a specific MFA device serial number.',
      default: '',
    },
    code: {
      type: 'string',
      description: 'Use a specific 6-digit MFA code.',
      default: '',
      alias: 'c',
    },
    quiet: {
      type: 'boolean',
      description: 'Run in quiet mode, suppressing informational messages.',
      default: false,
      alias: 'q',
    },
  },
  run: async ({ args }) => {
    if (!args.quiet) {
      consola.start('Starting multi-factor authentication...')
    }

    const result = await mfaWithCleanupStatus({
      profile: args.profile,
      region: args.region,
      serialNumber: args.serialNumber,
      code: args.code,
      quiet: args.quiet,
    }).catch((error: unknown) => {
      if (error instanceof InteractiveInputRequiredError) {
        consola.error(error.message)
      } else if (!args.quiet) {
        if (!(
          error instanceof ProfileSelectionError ||
          error instanceof DestinationProfileConflictError
        ))
          throw error
        consola.error(error.message)
      }
      process.exitCode = 1
    })

    if (result && !args.quiet) {
      consola.box(
        `Profile: ${result.profile}\nExpiration: ${result.expiration}`,
      )
      consola.success('Authentication successful.')
      if (result.cleanupDeferred) {
        consola.warn(
          'AWS profile recovery file cleanup was deferred until the next run.',
        )
      }
    }
  },
})

runMain(main)
