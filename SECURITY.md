# Segurança

## Dados de cliente

- Nunca versione arquivos `.accdb/.mdb` de clientes no git.
- Trabalhe sempre em cópia local; não use pastas sincronizadas sem controle.
- Calcule e registre o SHA-256 do arquivo recebido antes de qualquer processamento.
- Restrinja acesso ao diretório de trabalho e ao banco de destino.
- Não cole dados reais em issues, logs públicos ou capturas.
- Após a entrega, descarte cópias locais conforme a política do cliente.

## Aplicação

- Autenticação de demonstração com cookie de sessão assinado (HMAC) e expiração curta.
- Papéis: `admin` e `leitura`. Ações de escrita (migração/correção) exigem `admin`.
- Rate limit aplicado apenas na rota de login.
- Cabeçalhos de segurança básicos (CSP, X-Content-Type-Options, X-Frame-Options, Referrer-Policy, Permissions-Policy, COOP/CORP).
- Entradas de correção são revalidadas pelas mesmas regras antes de gravar.
- Auditoria somente-inserção para correções e eventos de carga.

## Limitações

- Segredos de demonstração não devem ser usados em produção.
- O banco padrão é SQLite local; para produção, usar PostgreSQL com credenciais gerenciadas.
- Não há proteção contra ataques direcionados além do básico esperado para uma demo.
