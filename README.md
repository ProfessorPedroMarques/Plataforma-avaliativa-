# Plataforma Avaliativa

Sistema web full-stack desenvolvido para a E.E. Coronel Ary Gomes para gerenciar o fluxo completo de submissão, avaliação e acompanhamento de TCCs dos alunos de Desenvolvimento de Sistemas.

**Stack:** Node.js + Express · Prisma + PostgreSQL · JWT · Frontend em HTML/CSS/JS puro.

## Como funciona

| Perfil | O que faz |
|---|---|
| **Administrador** | Cadastra professores e alunos (e-mail + **senha provisória**), monta os **grupos**, cadastra os **critérios de avaliação** (documentos e apresentação) e cria as **atividades**. |
| **Professor** | 1) Abre os **documentos enviados**, dá as notas e comenta (nota do grupo). 2) Na **avaliação da apresentação**, dá a nota individual de cada aluno e comenta. 3) Publica as notas. |
| **Aluno** | Envia os documentos do grupo e acompanha as notas no **dashboard**. |

### Cálculo da nota
- **Nota do grupo** = soma das notas dos critérios de **documento** (vale para todos os integrantes).
- **Nota da apresentação** (individual) = soma de (nota × peso) dos critérios de **apresentação**, que têm cadastro próprio. Com mais de um professor na banca, vale a média das avaliações completas.
- **Nota final do aluno** = nota do grupo + nota da apresentação.

A regra fica em um único lugar: `src/utils/rubricCalculation.js`.

### Consolidação (nota do grupo + nota individual)
A conta acima é a **média por pontos**, calculada sempre. A **nota final consolidada** usa a regra que o administrador confirma em *Relatórios e notas finais › Definir regra*:

| Nota | Cálculo |
|---|---|
| Documental do grupo | média dos professores nos critérios de documento (0 a 10) |
| Apresentação do grupo | média das avaliações individuais concluídas dos integrantes (0 a 10) |
| Geral do grupo | proporcional aos pontos **ou** com pesos definidos pelo administrador |
| Média individual | soma das notas dadas ao aluno ÷ quantidade de avaliações |
| Final do aluno | (média individual + nota geral do grupo) ÷ 2 **ou** a média por pontos |

- Sem regra confirmada, nada é consolidado. Antes de confirmar, a tela mostra a diferença aluno por aluno.
- Só avaliações concluídas contam. Pendência aparece como *Pendente*, nunca como zero.
- O aluno só vê a nota final depois que o administrador publica. A versão publicada fica congelada; se algo mudar, o grupo aparece como *Desatualizada* e republicar exige justificativa.
- Arredondamento: 2 casas, meio para cima, a cada etapa. Atividades individuais não entram (não há nota de grupo).

### Senha provisória
Professores e alunos são cadastrados com uma senha provisória. No primeiro acesso, o sistema obriga a criação de uma senha pessoal (o acesso fica bloqueado até a troca). O administrador pode redefinir uma senha provisória a qualquer momento.

## Instalação

```bash
npm install
cp .env.example .env        # ajuste DATABASE_URL, JWT_SECRET (32+ caracteres) e o admin inicial
npx prisma migrate deploy
npx prisma generate
npm run admin:create        # cria o administrador definido no .env
npm run dev                 # API em http://localhost:3000
npm test                    # testes (cria e apaga um banco temporário no PostgreSQL local)
npm run backup              # backup do banco e do código, com teste de restauração
```

Abra o `index.html` com o **Live Server** do VS Code em `http://127.0.0.1:5500` (endereço liberado no CORS; para outro endereço, ajuste `FRONTEND_URL` no `.env`).

Dados de teste (opcional, apenas desenvolvimento): `node src/scripts/seedDev.js`.

## Curso único
Todos os alunos pertencem à mesma turma e à mesma matéria: **Desenvolvimento de Sistemas**. Ao iniciar, o servidor cria (ou reaproveita) essa turma, a disciplina e o período letivo, e matricula automaticamente todos os alunos. Não há cadastro de turma nem matrícula manual.

## Roteiro de uso
1. **Admin › Professores e Alunos:** cadastre os professores e os alunos (o aluno pode já entrar em um grupo). Na lista de alunos, o seletor ao lado de cada nome muda o grupo dele.
2. **Admin › Grupos:** crie os grupos marcando os alunos de cada um. Cada aluno participa de um grupo só.
3. **Admin › 📄 Atividades — Documentos:** cadastre o que os grupos vão enviar (ex.: Documento do TCC), o prazo, os **critérios de avaliação do documento** e os **professores que corrigem os documentos** — tudo na mesma tela.
4. **Admin › 🎤 Avaliação da Apresentação:** seção **Critérios de Avaliação da Apresentação** — cadastro próprio, independente dos critérios dos documentos: nome, orientação ao avaliador, pontuação máxima, peso, ativo/inativo e ordem. Os critérios ativos aparecem automaticamente para a banca. Logo abaixo, marque os **professores da banca** de cada atividade.
5. **Aluno › Enviar Documentos:** escolhe os arquivos e clica em *Enviar documentos ao professor* (um clique: anexa e confirma).
6. **Professor › Documentos Enviados:** abre, baixa, dá as notas e comenta. Documentos anexados mas não confirmados pelo aluno também aparecem, marcados com aviso.
7. **Professor (banca) › Avaliação da Apresentação:** escolhe o projeto → vê o grupo e os integrantes → clica em **Avaliar** em cada aluno, dá a nota de cada critério, escreve observações e salva. Cada aluno tem a sua nota; cada professor da banca tem a sua avaliação (a nota da apresentação é a média da banca). Depois, *Publicar notas prontas*.
8. **Admin › Relatórios e notas finais:** confirme a regra, confira as pendências, publique a nota final de cada grupo e gere os PDFs (geral, por grupo ou por aluno).
9. **Aluno › Meu desempenho:** nota final com o cálculo passo a passo, notas do grupo, avaliação de cada professor, comentários e histórico. *Notas e feedback* continua com a média por pontos.
10. **Admin › Critérios avaliativos:** edite, reordene, ative, desative ou retire critérios de documentos e de apresentação.
11. **Admin › Auditoria:** quem fez o quê, quando e o que mudou.

Critérios de documentos podem ser **incluídos** até o primeiro lançamento de nota. Critério já usado: a nota máxima não muda; mudar o peso, desativar ou retirar mostra o impacto e exige motivo e confirmação. Ao ser retirado, ele sai das telas, mas as notas e os comentários ficam guardados. Notas já publicadas só mudam se o administrador marcar essa opção, o que gera uma revisão. Notas publicadas ficam congeladas; alterá-las exige justificativa (registrada no histórico).

**Cálculo:** nota do grupo = soma das notas dos critérios dos documentos · nota individual da apresentação = soma de (nota × peso) dos critérios da apresentação (média da banca) · **nota final = grupo + apresentação**.

## Identidade visual (PEI Ary Gomes)
- **Logo oficial:** `img/logo-pei-ary-gomes.jpg` (arquivo original, intacto). Versões de exibição geradas a partir dele: `img/logo-pei-ary-gomes-tela.png` (sem a linha cinza de digitalização na borda inferior), `img/simbolo-pei-ary-gomes.png` (círculo com a lâmpada, usado no menu recolhido) e `img/favicon.png`.
- **Paleta (extraída da logo):** amarelo `#F0A830` (ações principais e destaques), roxo `#3A2160` / `#2C184A` (títulos, menu lateral), azul `#D8F0F8` / `#3C93C4` (informações complementares), neutros de `#FFFFFF` a `#1B1722`; estados: sucesso `#1C7C4F`, alerta `#9A6200`, erro `#B42332`.
- **Tipografia:** IBM Plex Sans (Google Fonts, com fonte do sistema como alternativa).
- **Design System:** todas as variáveis e componentes ficam em `css/style.css` (botões, campos, tabelas, badges de status, alertas, modais, notificações, indicadores, estados vazios e de carregamento). Ícones SVG de traço único (Lucide, licença ISC) embutidos em `js/app.js`.
