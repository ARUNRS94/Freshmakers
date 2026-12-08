-- Configurable hierarchy map (e.g. Region > Area > Cluster). Sites belong to positions in the tree, not to people,
-- so a site stays visible to the people above it when an employee leaves or a login is disabled.
-- A user mapped to a position sees every site in that position and all positions below it. Safe to run repeatedly.

CREATE TABLE IF NOT EXISTS hierarchy_nodes (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'Supervisor',
  parent_id INT REFERENCES hierarchy_nodes(id),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX IF NOT EXISTS hierarchy_nodes_parent ON hierarchy_nodes(parent_id);

-- each site sits in exactly one position; the positions above it see it through the tree
CREATE TABLE IF NOT EXISTS hierarchy_node_sites (
  node_id INT NOT NULL REFERENCES hierarchy_nodes(id) ON DELETE CASCADE,
  site_id INT NOT NULL UNIQUE REFERENCES sites(id) ON DELETE CASCADE,
  PRIMARY KEY (node_id, site_id)
);

CREATE TABLE IF NOT EXISTS hierarchy_node_users (
  node_id INT NOT NULL REFERENCES hierarchy_nodes(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (node_id, user_id)
);
CREATE INDEX IF NOT EXISTS hierarchy_node_users_user ON hierarchy_node_users(user_id);
