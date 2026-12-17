import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'

/** 代替 AWS CLI は合図があるまでコードを読み取らない */
const fakeAws = `
  const fs = require('node:fs');
  const file = process.argv[2].slice(7);
  fs.writeFileSync('ready', file);
  const timer = setInterval(() => {
    if (!fs.existsSync('go')) return;
    fs.writeFileSync('result', fs.readFileSync(file));
    clearInterval(timer);
  }, 25);
  setTimeout(() => process.exit(1), 10000).unref();
`

/** 強制終了するまでコード準備直後で止まるか、代替 AWS CLI を起動する */
const writer = `
  import fs from 'node:fs/promises';
  import { spawn } from 'node:child_process';
  import { once } from 'node:events';
  import { syncBuiltinESMExports } from 'node:module';
  import { setTimeout } from 'node:timers/promises';
  if (process.argv[1] === 'prepared') {
    fs.rename = async (from) => {
      await fs.writeFile('ready', from);
      await setTimeout(10000);
      throw new Error('Writer was not interrupted.');
    };
    syncBuiltinESMExports();
  }
  await withMfaCodeFile('012345', async (file) => {
    // Windows でも親だけを終了させるため、該当ケースでは子を独立させる。
    const child = spawn(process.execPath, [
      '--eval', ${JSON.stringify(fakeAws)}, '--', '--token-code', 'file://' + file,
    ], { detached: process.argv[1] === 'orphan', stdio: 'ignore', windowsHide: true });
    const [status] = await once(child, 'close');
    if (status !== 0) throw new Error('Fake AWS CLI failed.');
  });
`

// ----------------------------------------
// recoverMfaCodeFiles
// ----------------------------------------
describe('recoverMfaCodeFiles', () => {
  test.each([
    ['AWS CLI の使用中は、コードファイルが保持される', 'active'],
    ['AWS CLI の起動前に強制終了すると、次回起動で回収される', 'prepared'],
    ['親だけを強制終了しても、AWS CLI がコードを読み取れる', 'orphan'],
  ])(
    '%s',
    async (_, stage) => {
      // 準備
      const cwd = await mkdtemp(join(tmpdir(), 'aws-mfa-code-test-'))
      const env = { TMPDIR: cwd, TEMP: cwd, SystemRoot: process.env.SystemRoot }
      const url = new URL('../mfa-code-file.ts', import.meta.url)
      const args = (code: string) => ['--input-type=module', '--eval', code]
      const from = JSON.stringify(url.href)
      const start = args(`import { withMfaCodeFile } from ${from}; ${writer}`)
      const recover = args(
        `import { recoverMfaCodeFiles } from ${from}; await recoverMfaCodeFiles()`,
      )
      const child = spawn(process.execPath, [...start, stage], { cwd, env })
      const exited = once(child, 'exit')
      try {
        const file = await vi.waitFor(
          async () => {
            const path = await readFile(join(cwd, 'ready'), 'utf8')
            await stat(path)
            return path
          },
          { timeout: 5000 },
        )
        if (stage === 'prepared') {
          execFileSync(process.execPath, recover, { cwd, env })
          await expect(stat(file)).resolves.toBeDefined()
        }
        if (stage !== 'active') {
          expect(child.kill('SIGKILL')).toBe(true)
          await exited
        }

        // 実行
        execFileSync(process.execPath, recover, { cwd, env })

        // 検証
        if (stage === 'prepared') {
          await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
        } else {
          await expect(stat(file)).resolves.toBeDefined()
          await writeFile(join(cwd, 'go'), '')
          await vi.waitFor(async () =>
            expect(await readFile(join(cwd, 'result'), 'utf8')).toBe('012345'),
          )
          if (stage === 'active') expect(await exited).toEqual([0, null])
        }
      } finally {
        child.kill('SIGKILL')
        await exited
        await rm(cwd, { recursive: true, force: true, maxRetries: 3 })
      }
    },
    15000,
  )
})
