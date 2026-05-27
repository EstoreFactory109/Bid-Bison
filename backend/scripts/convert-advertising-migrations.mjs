import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const sourceDir = path.resolve(root, process.argv[2] ?? path.join('..', 'server', 'migrations', 'user_migrations', 'advertising'));
const targetDir = path.resolve(root, process.argv[3] ?? path.join('src', 'migration', 'user_migrations', 'advertising'));

function scanCall(text, start) {
  const open = text.indexOf('(', start);
  let depth = 0;
  let quote = null;
  let escape = false;

  for (let i = open; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (depth === 0) return text.slice(open + 1, i);
  }
  return '';
}

function splitTopLevel(input) {
  const parts = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  let escape = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (quote) {
      if (escape) {
        escape = false;
      } else if (ch === '\\') {
        escape = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function safeUpBody(text) {
  const marker = 'function safeUp';
  const start = text.indexOf(marker);
  if (start === -1) return text;
  const open = text.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}') depth -= 1;
    if (depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

function stringArg(value) {
  const match = value.match(/['"]([^'"]+)['"]/);
  if (!match) return '';
  return match[1].replace(/^\{\{%?/, '').replace(/\}\}$/, '');
}

function normalizeProp(columnName) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(columnName) ? columnName : JSON.stringify(columnName);
}

function pascalCase(tableName) {
  return tableName
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

function camelCase(tableName) {
  const pascal = pascalCase(tableName);
  return pascal.charAt(0).toLowerCase() + pascal.slice(1);
}

function defaultValue(builder) {
  const match = builder.match(/->defaultValue\(([^)]*)\)/s);
  if (!match) return null;
  const raw = match[1].trim();
  if (raw === 'null') return null;
  if (/^['"]0['"]$/.test(raw)) return '0';
  if (/^['"][^'"]*['"]$/.test(raw)) return raw;
  return raw;
}

function typedDefault(builder, columnKind) {
  const raw = defaultValue(builder);
  if (raw === null) return null;
  if (['char', 'date', 'datetime', 'decimal', 'text', 'timestamp', 'varchar'].includes(columnKind)) {
    if (/^['"][^'"]*['"]$/.test(raw)) return raw;
    return JSON.stringify(String(raw));
  }
  return raw;
}

function convertColumn(name, builder) {
  let expr;
  let columnKind;
  if (builder.includes('->bigPrimaryKey(') || builder.includes('->bigPrimaryKey()')) {
    columnKind = 'bigint';
    expr = `bigint('${name}', { mode: 'number' }).primaryKey().autoincrement()`;
  } else if (builder.includes('->primaryKey(') || builder.includes('->primaryKey()')) {
    columnKind = 'int';
    expr = `int('${name}').primaryKey().autoincrement()`;
  } else if (builder.includes('->bigInteger(') || builder.includes('->bigInteger()')) {
    columnKind = 'bigint';
    expr = `bigint('${name}', { mode: 'number' })`;
  } else if (builder.includes('->smallInteger(') || builder.includes('->smallInteger()')) {
    columnKind = 'smallint';
    expr = `smallint('${name}')`;
  } else if (builder.includes('->tinyInteger(') || builder.includes('->tinyInteger()')) {
    columnKind = 'tinyint';
    expr = `tinyint('${name}')`;
  } else if (builder.includes('->integer(') || builder.includes('->integer()')) {
    columnKind = 'int';
    expr = `int('${name}')`;
  } else if (builder.includes('->float(') || builder.includes('->float()')) {
    columnKind = 'float';
    expr = `float('${name}')`;
  } else if (builder.includes('->double(') || builder.includes('->double()')) {
    columnKind = 'double';
    expr = `double('${name}')`;
  } else if (builder.includes('->decimal(') || builder.includes('->decimal()')) {
    columnKind = 'decimal';
    const precision = builder.match(/->decimal\((\d+)\s*,\s*(\d+)\)/);
    expr = precision ? `decimal('${name}', { precision: ${precision[1]}, scale: ${precision[2]} })` : `decimal('${name}')`;
  } else if (builder.includes('->boolean(') || builder.includes('->boolean()')) {
    columnKind = 'boolean';
    expr = `boolean('${name}')`;
  } else if (builder.includes('->dateTime(') || builder.includes('->dateTime()')) {
    columnKind = 'datetime';
    expr = `datetime('${name}', { mode: 'string' })`;
  } else if (builder.includes('->timestamp(') || builder.includes('->timestamp()')) {
    columnKind = 'timestamp';
    expr = `timestamp('${name}', { mode: 'string' })`;
  } else if (builder.includes('->date(') || builder.includes('->date()')) {
    columnKind = 'date';
    expr = `date('${name}', { mode: 'string' })`;
  } else if (builder.includes('->char(') || builder.includes('->char()')) {
    columnKind = 'char';
    const len = builder.match(/->char\((\d+)\)/)?.[1] ?? '1';
    expr = `char('${name}', { length: ${len} })`;
  } else if (builder.includes('->text(') || builder.includes('->text()')) {
    columnKind = 'text';
    expr = `text('${name}')`;
  } else {
    columnKind = 'varchar';
    const len = builder.match(/->string\((\d+)\)/)?.[1] ?? '255';
    expr = `varchar('${name}', { length: ${len} })`;
  }

  if (builder.includes('->notNull()')) expr += '.notNull()';
  const def = typedDefault(builder, columnKind);
  if (def !== null) expr += `.default(${def})`;
  return `${normalizeProp(name)}: ${expr}`;
}

function ensureTable(tables, tableName) {
  if (!tables.has(tableName)) {
    tables.set(tableName, { columns: new Map(), indexes: new Map() });
  }
  return tables.get(tableName);
}

function parseColumns(arrayArg) {
  const inner = arrayArg.trim().replace(/^\[/, '').replace(/\]$/, '');
  const columns = [];
  for (const item of splitTopLevel(inner)) {
    const idx = item.indexOf('=>');
    if (idx === -1) continue;
    const key = stringArg(item.slice(0, idx));
    if (!key) continue;
    columns.push([key, item.slice(idx + 2).trim()]);
  }
  return columns;
}

function parseFile(text, tables) {
  const body = safeUpBody(text);

  for (const match of body.matchAll(/\$this->createTable\s*\(/g)) {
    const args = splitTopLevel(scanCall(body, match.index));
    const tableName = stringArg(args[0] ?? '');
    if (!tableName || !args[1]) continue;
    const table = ensureTable(tables, tableName);
    for (const [name, builder] of parseColumns(args[1])) {
      table.columns.set(name, builder);
    }
  }

  for (const match of body.matchAll(/\$this->addColumn\s*\(/g)) {
    const args = splitTopLevel(scanCall(body, match.index));
    const tableName = stringArg(args[0] ?? '');
    const columnName = stringArg(args[1] ?? '');
    if (!tableName || !columnName || !args[2]) continue;
    ensureTable(tables, tableName).columns.set(columnName, args[2]);
  }

  for (const match of body.matchAll(/\$this->createIndex\s*\(/g)) {
    const args = splitTopLevel(scanCall(body, match.index));
    const indexName = stringArg(args[0] ?? '');
    const tableName = stringArg(args[1] ?? '');
    const columnNames = [...(args[2] ?? '').matchAll(/['"]([^'"]+)['"]/g)].map((item) => item[1]);
    if (!indexName || !tableName || columnNames.length === 0) continue;
    ensureTable(tables, tableName).indexes.set(indexName, columnNames);
  }
}

function importsFor(columns) {
  const used = new Set(['mysqlTable']);
  for (const col of columns) {
    if (col.includes('bigint(')) used.add('bigint');
    if (col.includes('boolean(')) used.add('boolean');
    if (col.includes('char(')) used.add('char');
    if (col.includes('date(')) used.add('date');
    if (col.includes('datetime(')) used.add('datetime');
    if (col.includes('decimal(')) used.add('decimal');
    if (col.includes('double(')) used.add('double');
    if (col.includes('float(')) used.add('float');
    if (col.includes('int(')) used.add('int');
    if (col.includes('smallint(')) used.add('smallint');
    if (col.includes('text(')) used.add('text');
    if (col.includes('timestamp(')) used.add('timestamp');
    if (col.includes('tinyint(')) used.add('tinyint');
    if (col.includes('varchar(')) used.add('varchar');
  }
  return [...used].sort();
}

function renderTable(tableName, table) {
  const variableName = camelCase(tableName);
  const columnLines = [...table.columns.entries()].map(([name, builder]) => `    ${convertColumn(name, builder)},`);
  const indexLines = [...table.indexes.entries()].map(
    ([indexName, columnNames]) => `    index('${indexName}').on(${columnNames.map((columnName) => `table.${normalizeProp(columnName)}`).join(', ')}),`,
  );
  const imports = importsFor(columnLines);
  if (indexLines.length) imports.push('index');
  imports.sort();

  const tableArgs = indexLines.length
    ? `,\n  (table) => [\n${indexLines.join('\n')}\n  ]`
    : '';

  return `import {\n${imports.map((name) => `  ${name},`).join('\n')}\n} from 'drizzle-orm/mysql-core';\n\nexport const ${variableName} = mysqlTable(\n  '${tableName}',\n  {\n${columnLines.join('\n')}\n  }${tableArgs},\n);\n`;
}

fs.mkdirSync(targetDir, { recursive: true });

const tables = new Map();
for (const fileName of fs.readdirSync(sourceDir).filter((name) => name.endsWith('.php')).sort()) {
  parseFile(fs.readFileSync(path.join(sourceDir, fileName), 'utf8'), tables);
}

const skipped = [];
const written = [];
for (const [tableName, table] of tables) {
  const target = path.join(targetDir, `${tableName}.ts`);
  if (fs.existsSync(target)) {
    skipped.push(tableName);
    continue;
  }
  fs.writeFileSync(target, renderTable(tableName, table));
  written.push(tableName);
}

console.log(JSON.stringify({ written, skipped }, null, 2));
