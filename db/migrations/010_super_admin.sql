ALTER TABLE staff MODIFY role ENUM('ADMIN', 'SCANNER', 'ISSUER', 'SUPER_ADMIN') NOT NULL;

-- Nobody could manage admins otherwise, so the first admin of an existing setup takes the new role.
UPDATE staff SET role = 'SUPER_ADMIN' WHERE role = 'ADMIN' ORDER BY id LIMIT 1;
