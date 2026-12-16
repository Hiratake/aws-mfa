import { execFileSync } from 'node:child_process'
import {
  appendFile,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { mfaOptions } from './fixtures/mfa'
import { mfa } from '../index'

const mocks = vi.hoisted(() => ({
  /** AWS CLI の設定読み書きと STS を差し替える */
  exec: vi.fn<typeof import('../utils/aws-cli').exec>(),
  /** 対話入力を差し替える */
  prompt: vi.fn(),
  /** 実ファイルの置き換えを失敗させる */
  rename: vi.fn<typeof import('node:fs/promises').rename>(),
}))

vi.mock('../utils/aws-cli', () => ({ exec: mocks.exec }))
vi.mock('consola', () => ({ consola: { prompt: mocks.prompt } }))
vi.mock('node:tty', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:tty')>()),
  isatty: () => true,
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rename: mocks.rename,
}))

// ----------------------------------------
// mfa
// ----------------------------------------
describe('mfa', () => {
  afterEach(() => {
    vi.resetAllMocks()
    vi.unstubAllEnvs()
  })

  test.each([
    [
      '2項目目の書き込みに失敗すると、元の設定が保持される',
      'set',
      'Example set failure.',
    ],
    [
      '置き換えに失敗すると、元の設定が保持される',
      'rename',
      'Example rename failure.',
    ],
    [
      'STS が失敗しても、反映済みの2項目が保持される',
      'sts',
      'Example STS failure.',
    ],
    [
      '対話中に別プロセスが設定した値が保持される',
      'concurrent',
      'AWS profile settings changed during input.',
    ],
  ])('%s', async (_, failure, message) => {
    // 準備
    const dir = await mkdtemp(join(tmpdir(), 'aws-mfa-source-'))
    const config = join(dir, 'config')
    const original = '[profile other]\noutput = text\n\n[profile example]\n'
    const withRegion = original + 'region = ap-northeast-1\n'
    const saved = withRegion + `mfa_serial = ${mfaOptions.serialNumber}\n`
    const concurrent = original + 'mfa_serial = GAHT12345678\n'
    try {
      await writeFile(config, original)
      const target = await realpath(config)
      vi.stubEnv('AWS_CONFIG_FILE', config)
      vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', join(dir, 'credentials'))
      const { rename } =
        await vi.importActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        )
      mocks.rename.mockImplementation(async (from, to) => {
        if (failure === 'rename' && to === target) throw new Error(message)
        await rename(from, to)
      })
      mocks.prompt
        .mockResolvedValueOnce('ap-northeast-1')
        .mockImplementationOnce(() => {
          if (failure === 'concurrent')
            execFileSync(
              process.execPath,
              [
                '--input-type=module',
                '--eval',
                'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[1], process.argv[2])',
                config,
                concurrent,
              ],
              { env: { SystemRoot: process.env.SystemRoot } },
            )
          return mfaOptions.serialNumber
        })
      mocks.exec.mockImplementation(
        async ([command, action, key, value], options) => {
          if (command === 'sts') {
            expect(await readFile(config, 'utf8')).toBe(saved)
            throw new Error(message)
          }
          if (action === 'list-profiles') return 'example\n'
          const file = options?.env?.AWS_CONFIG_FILE ?? config
          if (action === 'get')
            return (
              new RegExp(`^${key} = (.+)$`, 'm').exec(
                await readFile(file, 'utf8'),
              )?.[1] ?? ''
            )
          if (failure === 'set' && key === 'mfa_serial') {
            expect(await readFile(file, 'utf8')).toBe(withRegion)
            throw new Error(message)
          }
          await appendFile(file, `${key} = ${value}\n`)
          return ''
        },
      )

      // 実行・検証
      await expect(
        mfa({ ...mfaOptions, region: '', serialNumber: '' }),
      ).rejects.toThrow(message)
      expect(mocks.exec.mock.calls.some(([args]) => args[0] === 'sts')).toBe(
        failure === 'sts',
      )
      expect(await readFile(config, 'utf8')).toBe(
        failure === 'sts'
          ? saved
          : failure === 'concurrent'
            ? concurrent
            : original,
      )
      expect(
        mocks.rename.mock.calls.filter(([, to]) => to === target),
      ).toHaveLength(['rename', 'sts'].includes(failure) ? 1 : 0)
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})
