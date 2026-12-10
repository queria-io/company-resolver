-- 商号の正規化。Worker の src/normalize.ts と同じ規則にする (NFKC は models/names/mart/company_names.py で済ませる)

-- 法人格 (株式会社・有限会社・合同会社・合資会社・合名会社と、その略記)。無ければ NULL
{% macro legal_form(s) -%}
CASE
  WHEN regexp_matches({{ s }}, '株式会社|\(株\)') THEN '株式会社'
  WHEN regexp_matches({{ s }}, '有限会社|\(有\)') THEN '有限会社'
  WHEN regexp_matches({{ s }}, '合同会社|\(同\)') THEN '合同会社'
  WHEN regexp_matches({{ s }}, '合資会社|\(資\)') THEN '合資会社'
  WHEN regexp_matches({{ s }}, '合名会社|\(名\)') THEN '合名会社'
END
{%- endmacro %}

-- 商号の本体: 法人格と空白・中黒・ハイフン類を除き、英字を大文字に、小書きの仮名を大きい仮名にする
-- (商業登記では小書きの仮名を使えないため、両側で大きい仮名に揃える)
{% macro core_name(s) -%}
translate(
  upper(regexp_replace(
    regexp_replace({{ s }}, '株式会社|有限会社|合同会社|合資会社|合名会社|\((株|有|同|資|名)\)', '', 'g'),
    '[\s・‐―−–—-]', '', 'g')),
  'ァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎ', 'アイウエオツヤユヨワカケあいうえおつやゆよわ')
{%- endmacro %}

-- 候補の検索 (/v1/autocomplete) の引き当てに使う文字列: 商号の本体の平仮名を片仮名にする
-- (平仮名の商号もフリガナも、平仮名の入力も同じ文字列で引けるように)。worker/src/normalize.ts の kanaKey と同じ
{% macro kana_key(s) -%}
translate({{ core_name(s) }},
  'ぁあぃいぅうぇえぉおかがきぎくぐけげこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもゃやゅゆょよらりるれろゎわゐゑをんゔゕゖ',
  'ァアィイゥウェエォオカガキギクグケゲコゴサザシジスズセゼソゾタダチヂッツヅテデトドナニヌネノハバパヒビピフブプヘベペホボポマミムメモャヤュユョヨラリルレロヮワヰヱヲンヴヵヶ')
{%- endmacro %}

-- 文字 bigram (重複を除く)。1 文字の商号はその 1 文字
{% macro bigrams(s) -%}
CASE WHEN length({{ s }}) <= 1 THEN [{{ s }}]
     ELSE list_distinct([substr({{ s }}, i, 2) FOR i IN range(1, length({{ s }}))]) END
{%- endmacro %}


-- 市区町村の区分: local_government_code を数として n で割った余り (worker/src/normalize.ts の cityBucket)。local_government_code が無ければ 0
{% macro city_bucket(local_government_code, n) -%}
CAST(coalesce(TRY_CAST({{ local_government_code }} AS BIGINT), 0) % {{ n }} AS INTEGER)
{%- endmacro %}
