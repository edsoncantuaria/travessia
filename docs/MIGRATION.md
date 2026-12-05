# Guia de migração

## Política de sujeira (regra central)

Princípio: **rejeitar só o que não pode ser representado**; tudo que é qualidade de dado é **carregado com alerta** para correção humana.

- **Rejeita (não carrega):** chave primária ausente/duplicada, tipo impossível, ou chave estrangeira obrigatória apontando para registro que **não existe na origem** de forma irrecuperável.
- **Carrega com alerta (estruturado):** estoque negativo, descrição em branco, data nula, CNPJ zerado/inválido, CPF inválido, CPF duplicado, nome vazio, fornecedor inexistente num produto (FK nulificada), total de venda divergente da soma dos itens.
- Alertas ficam na tabela `Alert` com código, coluna, valor, mensagem em português e gravidade. A linha carregada permanece marcada para correção.
- Correção revalida pelas mesmas regras, aplica e resolve o alerta, com trilha de auditoria (quem/quando/antes/depois).

### Tabela de sujeiras da fixture (resultado esperado)

| Sujeira (origem) | Tabela | PK | Ação | Código do alerta/regra | Coluna problemática |
|---|---:|---:|---|---|---|
| CNPJ zerado | Fornecedores | 7 | carregar com alerta | `CNPJ_INVALIDO` | CNPJ (valor original mantido) |
| Estoque negativo (-4) | Produtos | 4 | carregar com alerta | `VALOR_NEGATIVO` | Estoque (valor original mantido) |
| Descrição em branco | Produtos | 10 | carregar com alerta | `OBRIGATORIO_VAZIO` | Descricao (vazio) |
| Fornecedor inexistente (99) | Produtos | 12 | carregar com alerta | `FK_ORFA_ORIGEM` | IdFornecedor (nulificado) |
| Data de cadastro nula | Produtos | 8 | carregar com alerta | `DATA_NULA` | DataCadastro (nula) |
| CPF duplicado (mesmo do id 4) | Clientes | 12 | carregar com alerta | `DUPLICADO` | CPF (valor original mantido) |
| CPF inválido | Clientes | 21 | carregar com alerta | `CPF_INVALIDO` | CPF (valor original mantido) |
| Nome vazio | Clientes | 31 | carregar com alerta | `OBRIGATORIO_VAZIO` | Nome (vazio) |
| Total divergente da soma dos itens | Vendas | 17,79,85,150,152,226,237,246,266,280 (10 vendas) | carregar com alerta | `TOTAL_DIVERGENTE` | Total (valor original mantido) |
| Item com produto inexistente na origem (500) | ItensVenda | 212 | **rejeitar** | `FK_ORFA_ORIGEM` | IdProduto |

**Rejeições (total = 1):** apenas o item 212 (ItensVenda, IdProduto=500). Justificativa: a FK é obrigatória (item sem produto não é representável no destino) e o produto 500 não existe na origem; não há valor seguro para nulificar. Nenhum outro caso.

**Alertas de validação (8):** CNPJ_INVALIDO=1, VALOR_NEGATIVO=1, OBRIGATORIO_VAZIO=2, FK_ORFA_ORIGEM=1 (produto), DATA_NULA=1, DUPLICADO=1, CPF_INVALIDO=1. **Alertas de conferência (10):** TOTAL_DIVERGENTE=10 (uma por venda divergente). **Total de alertas = 18.**

**Efeito colateral documentado (não é bug):** a venda 77 fica com divergência pós-carga porque o item 212 (rejeitado, irrecuperável) pertence a ela; a soma dos itens carregados difere do total declarado justamente pela ausência do item rejeitado. A conferência reporta isso separadamente como consequência esperada da rejeição, não como divergência nova introduzida pela carga.

## Passos

1. **Receber o arquivo**: receba o `.accdb`/`.mdb` do cliente e trabalhe em cópia local (nunca no repositório, nunca em pasta sincronizada sem controle). Calcule e registre o SHA-256.
2. **Inspecionar**: `npx tsx src/cli.ts inspect arquivo.accdb` para ver tabelas, colunas, tipos e contagens.
3. **Planejar**: `npx tsx src/cli.ts plan arquivo.accdb --out mapping.yml`. Revise o mapeamento (tipos, chaves, regras).
4. **Extrair**: `npx tsx src/cli.ts extract arquivo.accdb --out data/extract --plan mapping.yml`. Guarde o `manifest.json` (hashes).
5. **Carregar**: `npx tsx src/cli.ts load data/extract`. Linhas inválidas irrepresentáveis vão para rejeições; sujeiras de qualidade são carregadas com alertas.
6. **Verificar**: `npx tsx src/cli.ts verify data/extract`. Confirme contagens, somas, totais por mês e integridade referencial.
7. **Corrigir alertas/rejeições**: pelo painel (Alertas/Rejeições) ou pela API, com motivo. Cada correção registra antes/depois e reprocessa pelas mesmas validações.
8. **Exportar relatório**: pelo painel (Relatório/CSV) para entrega ao cliente.

## O que pode dar errado

- **Arquivo corrompido ou formato antigo**: o leitor pode falhar. Tente exportar pelo Access para um `.accdb` limpo.
- **Banco protegido por senha**: não suportado.
- **Nomes/tipos diferentes do esperado**: ajuste o `mapping.yml`.
- **FK obrigatória órfã**: linhas que referenciam registros inexistentes na origem e não podem ser nulificadas são rejeitadas. Corrija a origem ou a referência.
- **FK opcional órfã**: a linha é carregada com a referência nula e um alerta.
- **Totais divergentes**: o verify reporta; não corrige em silêncio. Divergências de origem viram alertas; divergência pós-carga nova é bug.
- **Reexecução**: a carga é idempotente por chave de origem; alertas resolvidos e correções do usuário não são sobrescritos.

## Como conferir totais

- Compare "Lidas = Gravadas + Rejeitadas" por tabela.
- Compare soma de `Total` das vendas (origem aceita x destino) e total por mês.
- Compare o total de cada venda com a soma de seus itens.
- Confira integridade referencial (nenhum órfão no destino).
- Confira alertas abertos e rejeições pendentes.

## Roteiro PostgreSQL (NÃO TESTADO)

Este repositório usa SQLite. Para PostgreSQL em produção (roteiro, não executado aqui):

1. Subir PostgreSQL (ver `docker-compose.yml`).
2. Alterar `prisma/schema.prisma`: `provider = "postgresql"` e `url = env("DATABASE_URL")`.
3. Ajustar `DATABASE_URL` para `postgresql://...`
4. Rodar `npx prisma migrate dev` (ou `db push` em ambiente de teste).
5. Rodar os mesmos comandos de extract/load/verify.
6. Validar tipos: `DateTime`/timezone, `Int` para centavos, constraints de FK.

Riscos conhecidos: diferenças de timezone, locking, e necessidade de migrações versionadas (não apenas db push).
