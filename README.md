# Travessia

Travessia é uma demonstração vendável de migração de bancos Microsoft Access (`.accdb`/`.mdb`) para um sistema web. O foco é migração típica de pequena empresa brasileira: extração, conferência, carga validada, rejeições explicadas, correção pós-carga e trilha de auditoria.

## O que este projeto faz

- Inspeciona um arquivo Access: tabelas, colunas, tipos, contagens e amostra.
- Gera um plano de mapeamento editável (`mapping.yml`) com regras de validação.
- Extrai tabelas para NDJSON com `manifest.json` (SHA-256 do arquivo de origem, SHA-256 por tabela, contagens, data/hora e versão da ferramenta).
- Carrega os dados validados em transação por tabela, na ordem de dependências.
- Rejeita linhas inválidas com motivo estruturado (código, mensagem, coluna, valor e regra) sem carregá-las no destino.
- Reexecuta de forma idempotente (upsert por chave de origem; não duplica).
- Verifica pós-carga: contagens (`lidas = gravadas + rejeitadas`), somas monetárias, total por mês, integridade referencial e recálculo do total de venda a partir dos itens.
- Permite correção pós-carga com reprocessamento pelas mesmas validações e trilha de auditoria somente-inserção (quem, quando, antes/depois, motivo).
- Exibe um painel web em português com pontes por tabela, selos de conferência, rejeições, auditoria, antes e depois e relatório.

## Honestidade sobre o que NÃO é

- Não promete migração zero-perda de qualquer Access do mundo.
- Não cobre macros VBA, formulários, relatórios, consultas salvas, anexos binários e bancos protegidos por senha/criptografados.
- Access com formato muito antigo ou corrompido pode falhar.
- PostgreSQL é o destino pretendido em produção, mas **este repositório só testa SQLite**. O roteiro de PostgreSQL é documentado em `docs/MIGRATION.md` e não foi testado.

## Requisitos

- Node.js 24+
- npm

## Instalação

```bash
npm install
npx prisma db push
```

## Uso (CLI)

```bash
# inspecionar
npx tsx src/cli.ts inspect fixtures/mercearia-horizonte.accdb

# gerar plano
npx tsx src/cli.ts plan fixtures/mercearia-horizonte.accdb --out mapping.yml

# extrair
npx tsx src/cli.ts extract fixtures/mercearia-horizonte.accdb --out data/extract --plan mapping.yml

# carregar
npx tsx src/cli.ts load data/extract

# verificar
npx tsx src/cli.ts verify data/extract
```

## Painel web

```bash
npm run dev
# abre http://127.0.0.1:3070
```

Login de demonstração:
- `admin@travessia.local` / `travessia123` (admin)
- `leitura@travessia.local` / `travessia123` (leitura)

## Fixture

`fixtures/mercearia-horizonte.accdb` é um Access 2010 real, gerado por `tools/GerarFixture.java` com Jackcess (Apache 2.0). Os JARs ficam em `tools/jars/` (baixados do Maven Central, ignorados no git).

Para regerar a fixture:

```bash
cd tools
mkdir -p jars
curl -L -o jars/jackcess-4.0.8.jar https://repo1.maven.org/maven2/com/healthmarketscience/jackcess/jackcess/4.0.8/jackcess-4.0.8.jar
curl -L -o jars/commons-lang3-3.17.0.jar https://repo1.maven.org/maven2/org/apache/commons/commons-lang3/3.17.0/commons-lang3-3.17.0.jar
curl -L -o jars/commons-logging-1.3.4.jar https://repo1.maven.org/maven2/commons-logging/commons-logging/1.3.4/commons-logging-1.3.4.jar
javac -cp "jars/*" -d . GerarFixture.java
java -cp ".:jars/*" GerarFixture ../fixtures/mercearia-horizonte.accdb
```

A fixture contém 5 tabelas (Fornecedores 8, Produtos 32, Clientes 60, Vendas 300, ItensVenda 891) com sujeiras propositais.

## Política de sujeiras (fixture)

| Sujeira | Política | Motivo |
|---|---|---|
| Produto com estoque negativo | Rejeitar | Valor inválido para estoque. |
| Produto com descrição em branco | Rejeitar | Campo obrigatório. |
| Produto com fornecedor inexistente (id 99) | Rejeitar | FK órfã: fornecedor não existe. |
| Produto com data de cadastro nula | Carregar com alerta | Campo opcional; ausência não impede carga. |
| Fornecedor com CNPJ zerado | Rejeitar | CNPJ inválido. |
| Cliente com CPF duplicado | Rejeitar (2ª ocorrência) | Primeira ocorrência é mantida; duplicada é rejeitada. |
| Cliente com CPF inválido | Rejeitar | Dígitos verificadores inválidos. |
| Cliente com nome vazio | Rejeitar | Campo obrigatório. |
| Item de venda órfão (produto 500) | Rejeitar | FK órfã: produto não existe. |
| Venda com total divergente da soma dos itens | Carregar e reportar divergência | Não se altera dado de origem em silêncio; o verify reporta. |

Efeitos em cascata: quando um fornecedor é rejeitado, produtos que o referenciam são rejeitados por FK; itens que referenciam produtos rejeitados também são rejeitados. Isso é intencional para manter integridade referencial no destino.

## Testes

```bash
npm run typecheck
npm run lint
npm run test
npx playwright test --config=e2e/playwright.config.ts
```

## Limitações honestas

- Leitor Access baseado em `mdb-reader` (JavaScript). Funciona para o formato da fixture (Access 2010) e para formatos comuns; formatos antigos/corrompidos podem falhar.
- A carga no destino é lenta para volumes grandes porque usa upsert por linha (idempotência). Adequado para demonstração/PME pequena; para volume maior, trocar por lote.
- O `verify` reporta divergências de origem (10 vendas com total divergente) e também divergências pós-carga causadas por rejeições em cascata; isso é intencional e transparente.
- E2E de interface cobre fluxo principal e responsividade; axe (color-contrast ativo) e teste de contraste por estilos computados rodam no e2e. Veja `docs/revisao.md` para números e correções encontradas/corrigidas.
- Sem deploy/CI neste repositório.

## Estrutura

- `src/migration/` — leitor, plano, extração, validação, carga, verificação, correção.
- `src/api/` — API REST (NestJS).
- `src/panel/` — painel HTML (Handlebars).
- `fixtures/` — fixture `.accdb` versionada.
- `tools/` — gerador da fixture (Java + Jackcess).
- `docs/` — migração, revisão, capturas, progresso.
