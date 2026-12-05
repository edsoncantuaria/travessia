import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractAccess } from "../src/migration/extract.js";
import { loadExtract, type LoadSummary } from "../src/migration/load.js";
import { disconnectPrisma, resetPrismaForTests } from "../src/migration/db.js";
import { RESULTADO_FIXTURE, resumoDaFixture } from "../src/landing.js";
import { fixturePath, makeTempDir, projectRoot, setupTestDb } from "./helpers.js";
import { textos } from "../src/textos.js";

describe("números da landing", () => {
  let summary: LoadSummary;

  beforeAll(async () => {
    setupTestDb();
    resetPrismaForTests();
    const extractDir = makeTempDir("landing-extract");
    extractAccess({ filePath: fixturePath, outDir: extractDir });
    summary = await loadExtract({ extractDir, actor: "teste-landing" });
  });

  afterAll(async () => {
    await disconnectPrisma();
  });

  it("batem com uma carga real da fixture, tabela por tabela", () => {
    const ponte = resumoDaFixture(fixturePath);
    expect(ponte.map((p) => p.tabela).sort()).toEqual(summary.tables.map((t) => t.sourceTable).sort());
    for (const t of summary.tables) {
      const p = ponte.find((x) => x.tabela === t.sourceTable)!;
      expect({ lidas: p.lidas, gravadas: p.gravadas, rejeitadas: p.rejeitadas, alertas: p.alertas }).toEqual({
        lidas: t.rowsRead,
        gravadas: t.rowsLoaded,
        rejeitadas: t.rowsRejected,
        alertas: t.rowsAlerted,
      });
    }
    expect(Object.keys(RESULTADO_FIXTURE)).toHaveLength(summary.tables.length);
  });

  it("a conta fecha: lidas = gravadas + rejeitadas", () => {
    for (const p of resumoDaFixture(fixturePath)) expect(p.lidas).toBe(p.gravadas + p.rejeitadas);
  });

  it("a tela de login não traz credenciais de teste", () => {
    const login = fs.readFileSync(path.join(projectRoot, "views", "login.hbs"), "utf8");
    expect(login).not.toMatch(/travessia123|@travessia\.local/);
    expect(JSON.stringify(textos.auth)).not.toMatch(/travessia123|@travessia\.local/);
  });
});
