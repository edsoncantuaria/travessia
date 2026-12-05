# Progresso

## Concluído

- Etapa A: leitor Access, inspect, plan (mapping.yml), extract determinístico com manifest/hashes, validações, carga transacional idempotente, rejeições estruturadas, auditoria, verify, correção pós-carga com trilha.
- Testes da fixture com contagens exatas por sujeira.
- Etapa B (base): API NestJS (auth demo, papéis, OpenAPI, rotas de migração/tabelas/rejeições/correção/auditoria/verify/export), painel Handlebars com pontes/selos/rejeições/correção por modal/auditoria/relatório, tema claro/escuro, fontes locais, logo/favicon/OG, 403/404/500.
- Etapa C (base): README, MIGRATION, LEGAL, SECURITY, CHANGELOG, LICENSE, docker-compose (documentado), revisao, screenshots.

## Pendente / ajuste fino

- Zerar a violação axe `landmark-one-main` (moderada) no e2e de responsividade.
- Otimizar carga por lote para volumes maiores (mantendo idempotência).
- Testar PostgreSQL de fato.
- Adicionar CI.
