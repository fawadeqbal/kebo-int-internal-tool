-- Read only. One money account's balance, document by document: what the cash book counts for each document
-- against what the ledger posted on that account for it. A row is a document where the two differ.
-- When the ledger check says an account differs ("account Cash (USD) ledger 141,482.30 vs today's figures
-- 147,800.30"), this says which document it is. Run with the company's slug and the account's name and currency;
-- on the server (from the app's folder, as ci-deploy.sh runs psql):
--   docker compose exec -T db psql -U kebo -d kebo -v slug=codecrood -v account=Cash -v cur=USD \
--     -f - < docs/ledger/money-account-diff.sql
-- kind/document: the ledger's source (account = the opening balance, movement = a payment or a move between
-- accounts, expense = a cost or its repayment); cash_book: what the cash book counts for it on this account;
-- ledger: what was posted on the account for it. A document only on one side: its posting is missing (or was not
-- reversed when the document was removed); on both sides with different amounts: a rate or a bank charge.
with acct as (
  select a.id, a.opening_on, a.opening_balance
    from money_accounts a join companies c on c.id = a.company_id
   where c.slug = :'slug' and a.name = :'account' and a.currency::text = :'cur'
),
book as (
  select 'account' as kind, acct.id::text as id, acct.opening_balance as amount from acct
  union all
  select 'movement', m.id::text, case m.direction when 'in' then m.amount else -m.amount end
    from money_movements m, acct where m.account_id = acct.id and m.voided_at is null and m.value_date >= acct.opening_on
  union all
  select 'movement', m.id::text, m.allocatable
    from money_movements m, acct where m.to_account_id = acct.id and m.direction = 'move' and m.voided_at is null and m.value_date >= acct.opening_on
  union all
  select 'expense', e.id::text, -e.amount
    from expenses e, acct where e.account_id = acct.id and e.voided_at is null and e.spent_on >= acct.opening_on
  union all
  select 'expense', e.id::text, -e.amount
    from expenses e, acct where e.repaid_account_id = acct.id and e.voided_at is null and e.repaid_on >= acct.opening_on
),
led as (
  select l.source_type as kind, l.source_id as id, sum(l.debit - l.credit) as amount,
         string_agg(distinct l.ref, ', ') as refs, min(l.date) as first_day, max(l.date) as last_day
    from ledger_entries l, acct where l.account = 'money:' || acct.id::text
   group by 1, 2
),
b as (select kind, id, sum(amount) as amount from book group by 1, 2)
select coalesce(b.kind, led.kind) as kind, coalesce(b.id, led.id) as document, led.refs,
       b.amount as cash_book, led.amount as ledger, coalesce(b.amount, 0) - coalesce(led.amount, 0) as difference,
       led.first_day, led.last_day
  from b full join led on led.kind = b.kind and led.id = b.id
 where coalesce(b.amount, 0) <> coalesce(led.amount, 0)
 order by abs(coalesce(b.amount, 0) - coalesce(led.amount, 0)) desc;
