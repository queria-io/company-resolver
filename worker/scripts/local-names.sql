with events as (
    select name, legal_entity_number, prefecture, city_and_county,
           greatest(change_date,update_date) as available,
           history_seq, close_date is not null or process='21' as closed
    from houjin_bangou.legal_entities.legal_entity_number_changes
    where change_date <= date '2026-12-01' and update_date <= date '2026-12-01'
), dated as (
    select *,min(available) over (
        partition by legal_entity_number order by history_seq
        rows between 1 following and unbounded following
    ) as until_day from events
)
select name,legal_entity_number,prefecture,city_and_county,available,until_day
from dated where not closed and name is not null
and (until_day is null or (available < until_day and until_day > date '2025-12-31'))
