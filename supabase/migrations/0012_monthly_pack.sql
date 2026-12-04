-- The monthly file pack (SIE, Månadsavstämning, Intelliplan sick leave, Workbuster), part A:
-- the closing accounts 8990 Resultat and 8999 Årets resultat leave the result.
--
-- 8999 carries the negative of a closed year's result, so with it the full-year result is 0
-- and December holds the year's result twice over. Ledger rows keep these accounts (they
-- still reconcile with #RES); only the account groups stop at 8989.
--
-- Idempotent and safe to run in the SQL editor: a range or description already edited in
-- Inställningar is left as it is.

update public.account_group_ranges set to_account = 8989
where (group_key, from_account, to_account) in (('bokslut_skatt', 8800, 8999), ('resultat', 3000, 8999));

update public.metrics
set description = 'Periodens resultat, konto 3000–8989 (utan bokslutets årets resultat 8990–8999).'
where key = 'resultat' and description = 'Periodens resultat, konto 3000–8999.';
