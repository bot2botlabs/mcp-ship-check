export async function find(db: any, name: string, table: string) {
  const q = "SELECT * FROM users WHERE name = '" + name + "'";
  await db.query(q);
  return db.query('SELECT id, name FROM ' + table);
}
