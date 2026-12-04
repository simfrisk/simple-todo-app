const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

const db = new Database('todos.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS todos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task TEXT NOT NULL,
    completed INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`);

app.use(express.json());
app.use(express.static('public'));

app.get('/api/todos', (req, res) => {
  const todos = db.prepare('SELECT * FROM todos ORDER BY created_at DESC, id DESC').all();
  res.json(todos);
});

app.post('/api/todos', (req, res) => {
  const { task } = req.body;
  if (!task) {
    return res.status(400).json({ error: 'Task is required' });
  }

  const result = db.prepare('INSERT INTO todos (task) VALUES (?)').run(task);
  const newTodo = db.prepare('SELECT * FROM todos WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(newTodo);
});

app.put('/api/todos/:id', (req, res) => {
  const { id } = req.params;
  const { completed } = req.body;

  db.prepare('UPDATE todos SET completed = ? WHERE id = ?').run(completed ? 1 : 0, id);
  const updatedTodo = db.prepare('SELECT * FROM todos WHERE id = ?').get(id);
  res.json(updatedTodo);
});

app.delete('/api/todos/:id', (req, res) => {
  const { id } = req.params;
  db.prepare('DELETE FROM todos WHERE id = ?').run(id);
  res.json({ message: 'Todo deleted' });
});

// Export jobs live in memory only. Progress is derived from elapsed time,
// so no timers are needed and the 6 second duration is easy to adjust.
const EXPORT_DURATION_MS = 6000;
const EXPORT_STEP_PERCENT = 5;
const EXPORT_TTL_MS = 60 * 60 * 1000;
const exportJobs = new Map();
let nextExportId = 1;

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function renderExport(job) {
  if (job.format === 'csv') {
    const lines = ['id,task,completed,created_at'];
    for (const r of job.rows) {
      lines.push([r.id, csvCell(r.task), r.completed ? 'true' : 'false', csvCell(r.created_at)].join(','));
    }
    return lines.join('\n') + '\n';
  }
  const items = job.rows.map((r) => ({
    id: r.id,
    task: r.task,
    completed: Boolean(r.completed),
    created_at: r.created_at
  }));
  return JSON.stringify(items, null, 2) + '\n';
}

function jobProgress(job) {
  const elapsed = Date.now() - job.startedAt;
  const raw = Math.min(100, (elapsed / EXPORT_DURATION_MS) * 100);
  return raw >= 100 ? 100 : Math.floor(raw / EXPORT_STEP_PERCENT) * EXPORT_STEP_PERCENT;
}

app.post('/api/exports', (req, res) => {
  const { format, includeCompleted } = req.body || {};
  if (format !== 'csv' && format !== 'json') {
    return res.status(400).json({ error: 'format must be csv or json' });
  }
  const now = Date.now();
  for (const [id, job] of exportJobs) {
    if (now - job.startedAt > EXPORT_TTL_MS) exportJobs.delete(id);
  }
  const sql = includeCompleted === true
    ? 'SELECT * FROM todos ORDER BY created_at DESC, id DESC'
    : 'SELECT * FROM todos WHERE completed = 0 ORDER BY created_at DESC, id DESC';
  const id = String(nextExportId++);
  exportJobs.set(id, { format, rows: db.prepare(sql).all(), startedAt: now });
  res.status(201).json({ id });
});

app.get('/api/exports/:id', (req, res) => {
  const job = exportJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Export not found' });
  const progress = jobProgress(job);
  res.json({
    status: progress >= 100 ? 'ready' : 'preparing',
    progress,
    count: job.rows.length
  });
});

app.get('/api/exports/:id/download', (req, res) => {
  const job = exportJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'Export not found' });
  if (jobProgress(job) < 100) return res.status(409).json({ error: 'Export is not ready yet' });
  const isCsv = job.format === 'csv';
  res.set('Content-Type', isCsv ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="todos.${isCsv ? 'csv' : 'json'}"`);
  res.send(renderExport(job));
});

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
