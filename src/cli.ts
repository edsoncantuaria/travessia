import "reflect-metadata";
import { Command } from "commander";
import fs from "node:fs";
import path from "node:path";
import { inspectAccess } from "./migration/access-reader.js";
import { buildDefaultPlan, writePlan } from "./migration/plan.js";
import { extractAccess } from "./migration/extract.js";
import { loadExtract } from "./migration/load.js";
import { verifyExtract } from "./migration/verify.js";
import { disconnectPrisma } from "./migration/db.js";

function ensureEnv(): void {
  const defaultAbs = path.resolve("data/travessia.sqlite");
  if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = `file:${defaultAbs}`;
  } else if (process.env.DATABASE_URL.startsWith("file:")) {
    const raw = process.env.DATABASE_URL.slice("file:".length);
    if (!path.isAbsolute(raw)) {
      // O .env do Prisma usa caminho relativo ao schema (../data/...). Para runtime usamos o padrão absoluto do projeto.
      process.env.DATABASE_URL = `file:${defaultAbs}`;
    }
  }
  const dbUrl = process.env.DATABASE_URL;
  if (dbUrl.startsWith("file:")) {
    const filePath = dbUrl.replace("file:", "");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
  }
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

async function main(): Promise<void> {
  ensureEnv();
  const program = new Command();
  program
    .name("travessia")
    .description("Migração de bancos Microsoft Access para sistema web")
    .version("0.1.0");

  program
    .command("inspect")
    .description("Inspeciona um arquivo Access (.accdb/.mdb)")
    .argument("<arquivo>", "Caminho do arquivo .accdb/.mdb")
    .option("--json", "Saída em JSON", false)
    .action((arquivo: string, opts: { json: boolean }) => {
      const info = inspectAccess(path.resolve(arquivo));
      if (opts.json) {
        printJson(info);
        return;
      }
      console.log(`Arquivo: ${info.fileName}`);
      console.log(`Tamanho: ${info.fileSize} bytes`);
      console.log(`SHA-256: ${info.sha256}`);
      console.log(`Tabelas: ${info.tables.length}`);
      for (const t of info.tables) {
        console.log(`\n[TABELA] ${t.name} (${t.rowCount} linhas, ${t.columns.length} colunas)`);
        for (const c of t.columns) {
          const flags = [c.type, c.nullable ? "nulo" : "obrigatório"];
          if (c.precision !== undefined) flags.push(`precisão=${c.precision}`);
          if (c.scale !== undefined) flags.push(`escala=${c.scale}`);
          console.log(`  - ${c.name}: ${flags.join(", ")}`);
        }
      }
    });

  program
    .command("plan")
    .description("Gera um plano de mapeamento (mapping.yml)")
    .argument("<arquivo>", "Caminho do arquivo .accdb/.mdb")
    .option("--out <arquivo>", "Arquivo de saída", "mapping.yml")
    .action((arquivo: string, opts: { out: string }) => {
      const plan = buildDefaultPlan(path.resolve(arquivo));
      const outPath = path.resolve(opts.out);
      writePlan(plan, outPath);
      console.log(`Plano gerado: ${outPath}`);
      console.log(`Tabelas: ${plan.tables.length}`);
      for (const t of plan.tables) {
        console.log(`  - ${t.sourceTable} -> ${t.targetTable} (${t.columns.length} colunas)`);
      }
    });

  program
    .command("extract")
    .description("Extrai tabelas para NDJSON + manifest.json")
    .argument("<arquivo>", "Caminho do arquivo .accdb/.mdb")
    .requiredOption("--out <pasta>", "Pasta de saída")
    .option("--plan <arquivo>", "Arquivo mapping.yml (opcional)")
    .action((arquivo: string, opts: { out: string; plan?: string }) => {
      const result = extractAccess({
        filePath: path.resolve(arquivo),
        outDir: path.resolve(opts.out),
        planPath: opts.plan ? path.resolve(opts.plan) : undefined,
      });
      console.log(`Extração concluída: ${result.outDir}`);
      console.log(`Arquivo origem: ${result.manifest.source.fileName}`);
      console.log(`SHA-256 origem: ${result.manifest.source.sha256}`);
      console.log(`Tabelas: ${result.manifest.tables.length}`);
      console.log(`Total de linhas: ${result.manifest.totalRows}`);
      for (const t of result.manifest.tables) {
        console.log(`  - ${t.sourceTable}: ${t.rowCount} linhas -> ${t.ndjsonFile} (${t.ndjsonSha256.slice(0, 12)}...)`);
      }
    });

  program
    .command("load")
    .description("Carrega um extrato no banco de destino")
    .argument("<pasta>", "Pasta do extrato")
    .option("--actor <nome>", "Nome do responsável", "cli")
    .action(async (pasta: string, opts: { actor: string }) => {
      const summary = await loadExtract({ extractDir: path.resolve(pasta), actor: opts.actor });
      console.log(`Carga concluída: ${summary.status}`);
      console.log(`Execução: ${summary.migrationRunId}`);
      console.log(`Origem: ${summary.sourceFile} (${summary.sourceHash.slice(0, 12)}...)`);
      console.log(`Lidas: ${summary.totalRead} | Gravadas: ${summary.totalLoaded} | Rejeitadas: ${summary.totalRejected}`);
      for (const t of summary.tables) {
        console.log(`  - ${t.sourceTable}: lidas=${t.rowsRead} gravadas=${t.rowsLoaded} rejeitadas=${t.rowsRejected} (${t.durationMs}ms) [${t.status}]`);
      }
    });

  program
    .command("verify")
    .description("Confere a carga contra o extrato")
    .argument("<pasta>", "Pasta do extrato")
    .option("--run <id>", "ID da execução")
    .action(async (pasta: string, opts: { run?: string }) => {
      const report = await verifyExtract(path.resolve(pasta), opts.run);
      console.log(`Verificação: ${report.ok ? "OK" : "DIVERGÊNCIAS ENCONTRADAS"}`);
      for (const c of report.checks) {
        console.log(`  ${c.ok ? "[OK]" : "[!!]"} ${c.name}: ${c.detail}`);
      }
      if (report.divergences.length > 0) {
        console.log(`\nDivergências (${report.divergences.length}):`);
        for (const d of report.divergences) {
          console.log(`  - ${d.tableName} ${d.sourcePk}: ${d.detail}`);
        }
      }
      if (!report.ok) process.exitCode = 1;
    });

  await program.parseAsync(process.argv);
}

main()
  .catch((err) => {
    console.error("Erro:", err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma().catch(() => undefined);
  });
