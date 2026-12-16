-- An entry with no scope stays in the history but no longer uses up the ticket.
-- This happens when its match day was moved or cancelled after people had entered.
ALTER TABLE admissions MODIFY entry_scope BIGINT UNSIGNED;
