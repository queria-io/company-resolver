-- 大阪府の基準日までに変更・更新された履歴から各法人の最後の状態を選ぶ。
with last_record as (
    select name, legal_entity_number, close_date, process
    from houjin_bangou.legal_entities.legal_entity_number_changes
    where change_date <= date '2026-03-01' and update_date <= date '2026-03-01'
    qualify row_number() over (
        partition by legal_entity_number order by history_seq desc
    ) = 1
)
select name, legal_entity_number
from last_record
where close_date is null and process <> '21' and name is not null
