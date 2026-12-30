-- Off means staff issue tickets only for paper coupons and website orders. January starts with it off.
ALTER TABLE tournaments ADD COLUMN direct_sales BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE tournaments SET direct_sales = FALSE WHERE kind = 'REAL';
