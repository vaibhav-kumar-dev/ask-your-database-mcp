# Ask your database

An MCP server that lets Claude answer questions from your database. **It reads, and that is all it can do.** Columns you mark private stay closed, and every question is written down.

**[Try it in your browser](https://vaibhav-kumar-dev.github.io/ask-your-database-mcp/)**. The real server runs inside the page. You can write your own SQL and try to break it.

![The live page: a member list with black bars over the private columns](docs/page.jpg)

## What you can ask

> Which film made the most money last week?
> Which evenings are the emptiest?
> How much of our money comes from members?

Claude looks at the tables, writes one `SELECT`, and answers with the number and where it comes from.

| Tool | What it does |
| --- | --- |
| `db_list_tables` | Every table with its size, its columns and what it holds |
| `db_look_at_table` | One table with types, usual values and three example rows. Private columns are covered |
| `db_run_select` | Runs one `SELECT`. It also takes the question in plain words, for the log |

## Why it cannot do damage

The protection is in the database, not in the prompt. A model can be talked into things. A login without the right to write cannot.

- **Postgres.** The server uses a login that may read the open columns and nothing else. Every question runs in a read-only transaction, through a cursor that accepts one `SELECT`.
- **SQLite.** The file is opened as a copy in memory. SQLite asks the server about every table and column before a statement runs, and gets a no for everything that is private or more than reading.
- **It checks itself first.** If the login could change data, read a private column, or if the rules file names a column that does not exist, the server does not start and says why.

```
Not started, because the login is not safe yet.
- The login "shop" can change data in: orders, customers.
- The login "shop" can read private columns: customers.email.
```

A private column cannot be shown, and it cannot be used to filter, sort or join either. `select id from members where email like 'ada%'` is refused too.

## Set it up

You need Node 22 or newer.

```bash
git clone https://github.com/vaibhav-kumar-dev/ask-your-database-mcp
cd ask-your-database-mcp
npm install && npm run build
```

**1. Write down what is private**, in `ask-db.json`:

```json
{
  "about":   { "orders": "One row per order. total is in cents." },
  "private": { "customers": ["name", "email", "phone"], "staff": "*" },
  "maxRows": 200,
  "timeoutMs": 10000
}
```

**2. Make a login that can only read** (Postgres, Supabase, Neon, RDS):

```bash
DATABASE_URL=postgres://owner:...@host/shop node dist/index.js login --rules ask-db.json
```

It prints the SQL and runs nothing. Read it, set a password, run it as the owner.

**3. Give it to Claude.** In Claude Code:

```bash
claude mcp add shop-numbers --env DATABASE_URL=postgres://ask_reader:...@host/shop \
  -- node /path/to/ask-your-database-mcp/dist/index.js --rules /path/to/ask-db.json
```

In Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "shop-numbers": {
      "command": "node",
      "args": ["/path/to/ask-your-database-mcp/dist/index.js", "--rules", "/path/to/ask-db.json"],
      "env": { "DATABASE_URL": "postgres://ask_reader:...@host/shop" }
    }
  }
}
```

For a SQLite file use `--sqlite shop.db` instead of `DATABASE_URL`.

**Several people, one server.** `--http 8080` serves it over HTTP on this machine. Set `ASK_DB_TOKEN` to a long random text and put your own HTTPS in front.

### Try it without your own data

```bash
npm run demo    # writes examples/cinema.db, a made-up cinema
node dist/index.js --sqlite examples/cinema.db --rules examples/cinema-rules.json
```

## The log

One line per question in `ask-db-log.jsonl`: the time, the question in plain words, the SQL, how many rows came back, or why it was refused. The answers themselves are not kept.

## Good to know

- Open columns go to Claude when you ask about them. If a column should never leave your database, mark it private.
- Small groups can give people away. If only one member lives in a postcode, that postcode is a name.
- A Postgres view shows what its owner may see. Views stay closed until you open them yourself, and the server lists the open ones when it starts.
- A SQLite file is read into memory, so this fits files up to a few hundred megabytes.

## Tests

```bash
npm test                                                  # SQLite
TEST_POSTGRES_URL=postgres://owner:...@localhost/empty npm test   # Postgres too, in an EMPTY database: the public schema is dropped
```

The tests try more than 30 ways to change something or to get a private column out, through a real MCP client, on both databases.

MIT licence. The cinema, its films and its members are made up.
