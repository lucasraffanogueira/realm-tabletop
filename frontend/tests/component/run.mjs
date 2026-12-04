// Executa os testes de componente (React + jsdom).
// - Empacota cada *.test.tsx com esbuild em JSX automático (react-jsx), como o Vite faz no app.
//   (O tsx não aplicava o jsx do tsconfig raiz e gerava React.createElement sem import.)
// - Carrega o setupDom com --import, antes de qualquer teste: os imports externos (React, Testing Library)
//   são avaliados antes do código empacotado, e a Testing Library lê o document na carga.
import { build } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const frontendDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const testDir = join(frontendDir, 'tests', 'component')
// Uma pasta de saída por execução. No Windows, uma pasta apagada pode ficar bloqueada por alguns segundos (indexação,
// watchers); recriar o mesmo nome falha com EPERM ou ENOENT. As pastas de execuções anteriores são removidas quando possível.
const cacheRoot = join(frontendDir, 'node_modules', '.cache')
const outDir = join(cacheRoot, `component-tests-${process.pid}`)
const setupEntry = join(testDir, 'setupDom.ts')

const testEntries = readdirSync(testDir)
  .filter((name) => name.endsWith('.test.tsx'))
  .map((name) => join(testDir, name))

if (testEntries.length === 0) {
  console.error('Nenhum teste de componente (*.test.tsx) encontrado em tests/component.')
  process.exit(1)
}

mkdirSync(outDir, { recursive: true })

await build({
  entryPoints: [setupEntry, ...testEntries],
  outdir: outDir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  jsx: 'automatic',
  packages: 'external',
  logLevel: 'warning',
})

const setupFile = join(outDir, 'setupDom.mjs')
const testFiles = testEntries.map((entry) => join(outDir, basename(entry).replace(/\.tsx$/, '.mjs')))

// Concorrência limitada: cada arquivo (jsdom + React) pode crescer muito. Com o padrão (uma por núcleo), somar os processos
// estourava a memória de uma máquina de 16 GB e o arquivo mais pesado era morto com "Zone Allocation failed".
const result = spawnSync(
  process.execPath,
  ['--import', pathToFileURL(setupFile).href, '--test-concurrency=2', '--test', ...testFiles],
  { cwd: frontendDir, stdio: 'inherit' },
)

try {
  // Remove a própria pasta de saída. Se o Windows ainda a mantiver em uso, fica no cache; o nome é único por execução.
  rmSync(outDir, { recursive: true, force: true })
} catch {
  // Pasta bloqueada: não interfere nas próximas execuções.
}
process.exit(result.status ?? 1)