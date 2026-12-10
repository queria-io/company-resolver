-- 法人ごとの最新の状態と、旧商号・旧所在地。閉鎖した法人も含める。
-- 前の行と比べて、商号が変わった行の前の商号と、所在地が変わった行の前の所在地を、変わった日とともに集める。
-- 適格請求書発行事業者の登録 (invoice) は、登録したことのある法人だけが持つ。状態は配布ファイルの作成日 (as_of) の時点。
-- Worker は法人番号の下 3 桁 (shard) のファイルを開き、行グループの legal_entity_number の最小・最大で選ぶ
WITH h AS (
    SELECT *,
        lag(name) OVER w AS prev_name,
        lag(prefecture) OVER w AS prev_prefecture,
        lag(city_and_county) OVER w AS prev_city,
        lag(street_number) OVER w AS prev_street_number,
        lag(local_government_code) OVER w AS prev_local_government_code
    FROM {{ ref('stg_houjin_bangou_history') }}
    WINDOW w AS (PARTITION BY legal_entity_number ORDER BY history_seq)
),
former_names AS (
    SELECT legal_entity_number, list({'name': prev_name, 'until': change_date} ORDER BY history_seq) AS former_names
    FROM h WHERE prev_name IS NOT NULL AND prev_name <> name
    GROUP BY legal_entity_number
),
former_addresses AS (
    SELECT legal_entity_number, list({
        'prefecture': prev_prefecture, 'city_and_county': prev_city, 'street_number': prev_street_number,
        'local_government_code': prev_local_government_code, 'until': change_date
    } ORDER BY history_seq) AS former_addresses
    FROM h
    WHERE history_seq > 1
        AND (prev_prefecture, prev_city, prev_street_number) IS DISTINCT FROM (prefecture, city_and_county, street_number)
    GROUP BY legal_entity_number
),
invoice AS (
    SELECT legal_entity_number, {
        'registration_number': registration_number,
        -- revoked は取消、expired は失効 (廃業や登録の取りやめ)、scheduled は登録の日がまだ来ていない
        'status': CASE WHEN disposal_date <= file_date THEN 'revoked' WHEN expire_date <= file_date THEN 'expired'
            WHEN registration_date > file_date THEN 'scheduled' ELSE 'registered' END,
        'registration_date': registration_date,
        'expire_date': expire_date,
        'disposal_date': disposal_date,
        'as_of': file_date
    } AS invoice
    FROM {{ ref('stg_invoice_issuers') }}
)
SELECT right(legal_entity_number, 3) AS shard, legal_entity_number, name, furigana, kind,
    postal_code, prefecture, city_and_county, street_number, local_government_code, assignment_date,
    close_date, close_cause, successor_legal_entity_number, former_names, former_addresses, invoice
FROM h LEFT JOIN former_names USING (legal_entity_number) LEFT JOIN former_addresses USING (legal_entity_number)
    LEFT JOIN invoice USING (legal_entity_number)
WHERE is_latest
ORDER BY shard, legal_entity_number
