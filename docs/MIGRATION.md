# Guia de migração

## Passos

1. **Receber o arquivo**: receba o `.accdb`/`.mdb` do cliente e trabalhe em cópia local (nunca no repositório, nunca em pasta sincronizada sem controle). Calcule e registre o SHA-256.
2. **Inspecionar**: `npx tsx src/cli.ts inspect arquivo.accdb` para ver tabelas, colunas, tipos e contagens.
3. **Planejar**: `npx tsx src/cli.ts plan arquivo.accdb --out mapping.yml`. Revise o mapeamento (tipos, chaves, regras).
4. **Extrair**: `npx tsx src/cli.ts extract arquivo.accdb --out data/extract --plan mapping.yml`. Guarde o `manifest.json` (hashes).
5. **Carregar**: `npx tsx src/cli.ts load data/extract`. Linhas inválidas vão para rejeições, não para o destino.
6. **Verificar**: `npx tsx src/cli.ts verify data/extract`. Confirme contagens, somas, totais por mês e integridade referencial.
7. **Corrigir rejeições**: pelo painel (Correções) ou pela API, com motivo. Cada correção registra antes/depois e reprocessa pelas mesmas validações.
8. **Exportar relatório**: pelo painel (Relatório/CSV) para entrega ao cliente.

## O que pode dar errado

- **Arquivo corrompido ou formato antigo**: o leitor pode falhar. Tente exportar pelo Access para um `.accdb` limpo.
- **Banco protegido por senha**: não suportado.
- **Nomes/tipos diferentes do esperado**: ajuste o `mapping.yml`.
- **FK órfã**: linhas que referenciam registros inexistentes são rejeitadas (ou causam rejeição em cascata). Corrija o cadastro de origem ou a referência.
- **Totais divergentes**: o verify reporta; não corrige em silêncio. Investigue a origem.
- **Reexecução**: a carga é idempotente por chave de origem; rejeições já corrigidas não são recriadas como pendentes.

## Como conferir totais

- Compare "Lidas = Gravadas + Rejeitadas" por tabela.
- Compare soma de `Total` das vendas (origem aceita x destino) e total por mês.
- Compare o total de cada venda com a soma de seus itens.
- Confira integridade referencial (nenhum órfão no destino).

## Roteiro PostgreSQL (NÃO TESTADO)

Este repositório usa SQLite. Para PostgreSQL em produção (roteiro, não executado aqui):

1. Subir PostgreSQL (ver `docker-compose.yml`).
2. Alterar `prisma/schema.prisma`: `provider = "postgresql"` e `url = env("DATABASE_URL")`.
3. Ajustar `DATABASE_URL` para `postgresql://...`
4. Rodar `npx prisma migrate dev` (ou `db push` em ambiente de teste).
5. Rodar os mesmos comandos de extract/load/verify.
6. Validar tipos: `DateTime`/timezone, `Int` para centavos, constraints de FK.

Riscos conhecidos: diferenças de timezone, locking, e necessidade de migrações versionadas (não apenas db push).
