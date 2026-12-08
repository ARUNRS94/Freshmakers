-- Employees can be mapped to hierarchy positions (each position is an employee designation).
-- A login linked to a mapped employee sees the sites below that position. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS hierarchy_node_employees (
  node_id INT NOT NULL REFERENCES hierarchy_nodes(id) ON DELETE CASCADE,
  employee_id INT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  PRIMARY KEY (node_id, employee_id)
);
CREATE INDEX IF NOT EXISTS hierarchy_node_employees_employee ON hierarchy_node_employees(employee_id);
