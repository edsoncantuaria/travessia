// Cria as tabelas no SQLite da demo a partir do SQL gerado no build
// (prisma migrate diff --from-empty), sem precisar do CLI do Prisma no runtime.
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const [dbFile, sqlFile] = process.argv.slice(2);
const db = new DatabaseSync(dbFile);
db.exec(fs.readFileSync(sqlFile, "utf8"));
db.close();
