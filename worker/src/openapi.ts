// 仕様書 (/openapi.json) と、それを人が読める形で出すページ (/docs)。応答の形を変えたら、ここも同じ PR で直す
// (test/openapi.test.ts が、app の経路と仕様書のパスがそろっていることを確かめる)

/** API のバージョン。1.0.0 より前は互換性を約束しない (worker/README.md の「API の互換性」) */
export const API_VERSION = "0.1.0";

const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
const nstr = (description?: string) => ({
  type: ["string", "null"],
  ...(description ? { description } : {}),
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: object, description: string) => ({
  description,
  content: { "application/json": { schema } },
});
const error = (description: string) => json(ref("Error"), description);
const query = (name: string, schema: object, description: string, required = false) => ({
  name,
  in: "query",
  required,
  description,
  schema,
});

const ERRORS = {
  400: error("パラメータが不正 (code: invalid_request)"),
  401: error(
    "API キーが無いか正しくない (code: invalid_key) か、有効期限が切れている (code: key_expired)",
  ),
  403: error(
    "キーが止められている (code: key_suspended)、キーに登録していない Origin から呼んだ (code: origin_not_allowed)、キーでこの API を許可していない (code: api_not_allowed)",
  ),
  429: error(
    "回数の上限を超えた (code: rate_limited)。無料のキーは 1 分に 300 回・1 日 5 万回、Pro のキーは 1 分に 3,000 回。アカウントの月間枠を使い切ったときは code: quota_exceeded。Retry-After に次に呼べるまでの秒数",
  ),
  500: error("サーバーの問題 (code: internal)"),
};

const nameParam = query("name", { type: "string", maxLength: 200 }, "企業名", true);
const addressParam = query(
  "address",
  { type: "string", maxLength: 200 },
  "住所 (任意)。市区町村まであれば候補を絞る",
);
const addressKindParam = query(
  "address_kind",
  { type: "string", enum: ["headquarters", "site"] },
  "住所の種類 (任意)。`headquarters` は本店、`site` は支店・事業所の住所。`site` では、商号の本体が同じ法人が全国に 1 件だけで市区町村も一致するときだけ `matched` にし、ほかは `candidates` にする。`headquarters` では、同じ都道府県のほかの市区町村に同じ商号の法人があっても `matched` にする。本店か事業所か分からなければ渡さない",
);
const limitParam = query(
  "limit",
  { type: "integer", minimum: 1, maximum: 20, default: 10 },
  "返す候補の数",
);

const schemas = {
  Error: {
    type: "object",
    required: ["error"],
    properties: {
      error: {
        type: "object",
        required: ["code", "message"],
        properties: {
          code: {
            type: "string",
            enum: [
              "invalid_request",
              "invalid_key",
              "key_expired",
              "key_suspended",
              "origin_not_allowed",
              "api_not_allowed",
              "pro_required",
              "not_found",
              "method_not_allowed",
              "job_running",
              "job_restart_required",
              "payload_too_large",
              "rate_limited",
              "quota_exceeded",
              "internal",
            ],
            description: "エラーの種類。一度出した code の意味は変えない",
          },
          message: str("人が読むための説明 (英語)"),
        },
      },
    },
  },
  Source: {
    type: "object",
    required: ["dataset", "version", "attribution"],
    properties: {
      operator_version: str("事業所の履歴のバージョン (mode=site)"),
      dataset: str("索引のデータセット (所有者/名前。queria/company_resolver)"),
      version: nstr("結果に使った索引のバージョン (データセットのバージョンの ID)"),
      reverse_version: str(
        "法人番号からの逆引きに使用した FDL の版。ジョブは逆引きした結果のセグメントがある場合に返す",
      ),
      attribution: str("出典の表示。結果を公開するときは一緒に表示する"),
    },
  },
  Evidence: {
    type: "object",
    required: ["name", "legal_form", "city", "town"],
    properties: {
      name: str(
        "商号の照合の根拠。exact・former (旧商号)・edit(n) (編集距離 n) など。値の一覧は DESIGN.md",
      ),
      legal_form: { type: "string", enum: ["exact", "mismatch", "missing"] },
      city: { type: "string", enum: ["exact", "mismatch", "missing"] },
      town: {
        type: "string",
        enum: ["exact", "mismatch", "missing"],
        description:
          "住所の町字 (大字・町名) と本店所在地の町字の比較。市区町村が一致しないとき、どちらかの町字が分からないときは missing",
      },
    },
  },
  Candidate: {
    type: "object",
    required: [
      "legal_entity_number",
      "name",
      "prefecture",
      "city",
      "local_government_code",
      "status",
      "close_date",
      "successor_legal_entity_number",
      "evidence",
    ],
    properties: {
      legal_entity_number: str("法人番号 (13 桁)"),
      name: str("今の商号。閉鎖した法人は閉鎖された時点の商号"),
      former_name: str("旧商号と照合した候補の、その旧商号"),
      prefecture: nstr(),
      city: nstr(),
      local_government_code: nstr("本店の市区町村の全国地方公共団体コード (6 桁)"),
      status: {
        type: "string",
        enum: ["active", "closed"],
        description:
          "closed は登記記録が閉鎖された法人。閉鎖した法人は、商号が入力と同じときだけ候補に入り、先頭でも応答の status は matched にならない",
      },
      close_date: nstr("登記記録の閉鎖日 (YYYY-MM-DD)。現存する法人は null"),
      successor_legal_entity_number: nstr(
        "合併で解散した法人の承継先の法人番号。記録が無いときは null",
      ),
      evidence: ref("Evidence"),
    },
  },
  Answer: {
    type: "object",
    required: ["status", "same_name_count", "results", "source"],
    properties: {
      status: {
        type: "string",
        enum: ["matched", "ambiguous", "candidates", "not_found"],
        description:
          "matched は 1 件に絞れたとき。同名の閉鎖法人の承継先番号が先頭の存続法人と一致する場合（別の市区町村を含む）や、閉鎖法人の市区町村と町字が入力と一致する場合は candidates として確定を保留",
      },
      historical_conflict: {
        type: "boolean",
        description:
          "別法人が以前に同じ正規化商号・法人格と市区町村を使用し、確定を保留した場合のみ true。承継の証明ではありません。",
      },
      same_name_count: {
        type: ["integer", "null"],
        description: "商号と法人格が入力と同じ法人の数",
      },
      results: { type: "array", items: ref("Candidate") },
      source: ref("Source"),
    },
  },
  Suggestion: {
    type: "object",
    required: [
      "legal_entity_number",
      "name",
      "furigana",
      "prefecture",
      "city",
      "street_number",
      "local_government_code",
      "evidence",
    ],
    properties: {
      legal_entity_number: str("法人番号 (13 桁)"),
      name: str("今の商号"),
      furigana: nstr("フリガナ。正引きで埋めた候補は null"),
      prefecture: nstr(),
      city: nstr(),
      street_number: nstr("丁目番地等。正引きで埋めた候補は null"),
      local_government_code: nstr(),
      former_name: str("旧商号と照合した候補の、その旧商号"),
      evidence: {
        type: "object",
        description:
          '前方一致は {"name": "exact" | "prefix"} か {"furigana": "exact" | "prefix"}。正引きで埋めた候補は正引きの evidence.name の値',
      },
    },
  },
  Invoice: {
    type: "object",
    required: [
      "registration_number",
      "status",
      "registration_date",
      "expire_date",
      "disposal_date",
      "as_of",
    ],
    properties: {
      registration_number: str("登録番号 (T + 法人番号)"),
      status: {
        type: "string",
        enum: ["registered", "scheduled", "expired", "revoked"],
        description: "as_of の時点の状態",
      },
      registration_date: nstr("登録年月日 (YYYY-MM-DD)"),
      expire_date: nstr("失効年月日"),
      disposal_date: nstr("取消年月日"),
      as_of: nstr("取り込んだ国税庁データの基準日"),
    },
  },
  Company: {
    type: "object",
    properties: {
      legal_entity_number: str("法人番号 (13 桁)"),
      status: { type: "string", enum: ["active", "closed"] },
      name: nstr("商号。国税庁のデータに無い法人は null"),
      furigana: nstr(),
      kind: nstr("法人種別 (国税庁の法人番号公表サイトのコード。301 は株式会社)"),
      postal_code: nstr("本店所在地の郵便番号 (7 桁)"),
      prefecture: nstr(),
      city: nstr(),
      street_number: nstr(),
      local_government_code: nstr(),
      assignment_date: nstr("法人番号の指定年月日"),
      close_date: nstr(),
      close_cause: nstr("閉鎖の事由のコード"),
      successor_legal_entity_number: nstr("合併で解散した法人の承継先の法人番号"),
      former_names: {
        type: "array",
        items: {
          type: "object",
          properties: { name: str(), until: nstr("その商号でなくなった日") },
        },
      },
      former_addresses: {
        type: "array",
        items: {
          type: "object",
          properties: {
            prefecture: nstr(),
            city: nstr(),
            street_number: nstr(),
            local_government_code: nstr(),
            until: nstr(),
          },
        },
      },
      invoice: {
        oneOf: [ref("Invoice"), { type: "null" }],
        description:
          "適格請求書発行事業者の登録。法人番号に対応する情報がない場合は null。未登録や失効を意味しません",
      },
      source: ref("Source"),
    },
  },
  Job: {
    type: "object",
    required: ["id", "status", "rows", "processed_rows", "created_at", "expires_at", "source"],
    properties: {
      id: str("ジョブの ID (UUID)"),
      status: {
        type: "string",
        enum: ["running", "done", "restart_required"],
        description:
          "版変更で最大3回、同じ ID で自動再実行する。上限を超えると restart_required で停止し、CSV 全体の再投入が必要",
      },
      rows: { type: "integer" },
      processed_rows: {
        type: "integer",
        description: "現在の実行で照合済みの行数。自動再実行で 0 に戻ることがある",
      },
      created_at: str(),
      expires_at: str("結果を返す期限 (作成から 7 日)"),
      source: ref("Source"),
    },
  },
};

const batchResponse = {
  type: "object",
  required: ["results", "source"],
  properties: {
    results: {
      type: "array",
      description: "入力と同じ順に、単件の正引きと同じ応答を並べます。",
      items: ref("Answer"),
    },
    source: ref("Source"),
  },
};

export const openapi = {
  openapi: "3.1.0",
  info: {
    title: "Queria Company Resolver",
    version: API_VERSION,
    description: [
      "企業名・住所から法人番号を照合し、法人番号から法人の状態を返す API。",
      "API キーを `Authorization: Bearer` で渡す（`key` のクエリは Origin を登録したブラウザ用のキーだけ）。キーは [queria.io](https://queria.io/settings/developer-keys) でログインして発行する。ブラウザから呼ぶときは、呼び出し元の Origin をキーに登録する。",
      '結果を公開するときは `source.attribution` の出典も表示する。エラーは `{"error": {"code", "message"}}` の形で返す。',
      "未定義のクエリパラメータや JSON のキーを指定すると、400 (invalid_request) を返します。",
      "回数の上限はキーごとに、無料のキーが 1 分に 300 回・1 日 5 万回、Pro のキーが 1 分に 3,000 回。ほかに IP アドレスごとに、`/v1/forward/batch` は 1 分に 10 回、`POST /v1/jobs` は 1 分に 2 回まで。`POST /v1/jobs` は Pro のキーだけが使える。無料のキーで結果を公開するときは出典を表示する。",
      "`info.version` はセマンティックバージョニングで付ける。1.0.0 より前は互換性を約束しないが、変えるときは [GitHub Releases](https://github.com/queria-io/company-resolver/releases) に書く。照合の規則は [DESIGN.md](https://github.com/queria-io/company-resolver/blob/main/DESIGN.md)。",
    ].join("\n\n"),
  },
  servers: [{ url: "https://company-resolver.queria.io" }],
  paths: {
    "/v1/establishments/resolve": {
      get: {
        summary: "介護・障害福祉の事業所を照合して運営法人の候補を返す",
        parameters: [
          query(
            "service_code",
            { type: "string", pattern: "^[0-9]{2,3}$" },
            "サービスコード",
            true,
          ),
          query(
            "establishment_number",
            { type: "string", pattern: "^[0-9]{2}[0-9A-Z][0-9]{7}$" },
            "事業所番号",
            true,
          ),
          query(
            "as_of",
            { type: "string", format: "date" },
            "台帳の照合日。法人登記の時点は索引のバージョンに従う",
            true,
          ),
          query("name", { type: "string", maxLength: 200 }, "事業所名", true),
          query("address", { type: "string", maxLength: 200 }, "事業所住所", true),
        ],
        responses: {
          200: json(
            {
              type: "object",
              required: [
                "candidates",
                "status",
                "name_search",
                "relation",
                "version",
                "operator_version",
                "attribution",
                "conflict",
              ],
              properties: {
                candidates: { type: "array", maxItems: 5, items: str("法人番号") },
                status: { type: "string", enum: ["candidates", "not_found"] },
                conflict: { type: "boolean" },
                operator_version: str("事業所履歴のバージョン"),
                version: nstr("法人索引のバージョン"),
                attribution: { type: "array", items: str() },
                name_search: {
                  ...schemas.Answer,
                  required: ["status", "same_name_count", "results"],
                },
                relation: {
                  type: "object",
                  required: ["reason"],
                  properties: {
                    reason: {
                      type: "string",
                      enum: [
                        "observed",
                        "prior",
                        "municipal",
                        "notice_review",
                        "related_service",
                        "no_snapshot",
                        "stale",
                        "missing_site",
                        "identity_conflict",
                        "invalid_number",
                        "unresolved_rows",
                      ],
                    },
                    owner_basis: {
                      type: "string",
                      enum: ["unique_name", "reported_number", "same_city"],
                    },
                    notice_action: {
                      type: "string",
                      enum: ["designated", "closed", "suspended", "resumed", "conflict"],
                    },
                    effective_on: str("異動日"),
                    published_on: str("公表日"),
                    precision: { type: "string", enum: ["day", "month"] },
                    supporting_service_code: str("参考にした別サービスのコード"),
                    observed_dates: { type: "array", items: { type: "string", format: "date" } },
                    observed_on: str("原票の基準日"),
                    next_check_on: str("次の確認日。終了日ではない"),
                    legal_entity_number: str(),
                    corporate_name: nstr(),
                    source_url: str(),
                    source_sha256: str(),
                  },
                },
              },
            },
            "確認用の候補。運営主体は自動確定しません",
          ),
          ...ERRORS,
          503: error("事業所の履歴が使用できません (operator_unavailable)"),
        },
      },
    },
    "/v1/forward": {
      get: {
        summary: "企業名から法人番号の候補を返す",
        parameters: [nameParam, addressParam, addressKindParam, limitParam],
        responses: { 200: json(ref("Answer"), "照合の結果"), ...ERRORS },
      },
    },
    "/v1/forward/batch": {
      post: {
        summary: "20 件までまとめて照合する",
        description:
          "1 回の照合で使う CPU 時間を抑えるため、上限は 20 件です。さらに多い場合は POST /v1/jobs を使います。月の利用量は問い合わせ 1 件を 1 回と数え、1 分あたりの回数の上限は 1 回の呼び出しで 1 回と数えます。",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                additionalProperties: false,
                required: ["queries"],
                properties: {
                  queries: {
                    type: "array",
                    minItems: 1,
                    maxItems: 20,
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: ["name"],
                      properties: {
                        name: str(),
                        address: str(),
                        address_kind: {
                          ...addressKindParam.schema,
                          description: addressKindParam.description,
                        },
                        limit: limitParam.schema,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: json(batchResponse, "queries と同じ順の結果"),
          ...ERRORS,
          413: error("本文が大きすぎる (code: payload_too_large)"),
        },
      },
      get: {
        summary: "20 件までまとめて照合する (GET)",
        description:
          "URL しか読めないツール (DuckDB の read_json など) 向け。name を繰り返し、address を渡すなら name と同じ数だけ同じ順に繰り返す。1 回の照合で使う CPU 時間と URL の長さを抑えるため、上限は 20 件です。数え方は POST と同じです。",
        parameters: [
          query("name", { type: "array", items: { type: "string" } }, "企業名", true),
          query("address", { type: "array", items: { type: "string" } }, "住所"),
          {
            ...addressKindParam,
            description: `${addressKindParam.description}。すべての問い合わせに効く`,
          },
          limitParam,
        ],
        responses: { 200: json(batchResponse, "name と同じ順の結果"), ...ERRORS },
      },
    },
    "/v1/autocomplete": {
      get: {
        summary: "商号の途中までの入力から法人の候補を返す",
        description:
          "前方一致する現存の法人を返す。前半（limit の半分を切り上げた件数）までは EDINET の提出者を資本金の大きい順に、残りは一致した文字列の短い順に並べる。平仮名・片仮名のフリガナでも引ける。前方一致する法人が limit に足りなければ正引きの候補で埋める",
        parameters: [
          nameParam,
          limitParam,
          query(
            "session",
            { type: "string", pattern: "^[A-Za-z0-9_-]{8,64}$" },
            "入力セッションの ID",
          ),
        ],
        responses: {
          200: json(
            {
              type: "object",
              required: ["results", "source"],
              properties: {
                results: { type: "array", items: ref("Suggestion") },
                source: ref("Source"),
              },
            },
            "候補",
          ),
          ...ERRORS,
        },
      },
    },
    "/v1/reverse": {
      get: {
        summary: "法人番号から法人の今の状態を返す",
        parameters: [
          query("legal_entity_number", { type: "string", pattern: "^\\d{13}$" }, "法人番号", true),
        ],
        responses: {
          200: json(ref("Company"), "法人"),
          404: error("法人番号が見つからない (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/securities/{code}": {
      get: {
        summary: "証券コード (日本) かティッカー (米国) から会社の ID を返す",
        parameters: [
          {
            name: "code",
            in: "path",
            required: true,
            schema: { type: "string" },
            description:
              "日本は証券コード (4 桁か EDINET の 5 桁。7203 と 72030 は同じ)、米国はティッカー (BRK.B・BRK/B は BRK-B として引く)",
          },
          query(
            "country",
            { type: "string", enum: ["JP", "US"], default: "JP" },
            "国 (ISO 3166-1)。id は JP なら法人番号、US なら SEC の CIK (10 桁)",
          ),
        ],
        responses: {
          200: json(
            {
              type: "object",
              properties: {
                code: str("表の書き方にそろえたコード"),
                country: str(),
                companies: {
                  type: "array",
                  description: "同じティッカーを 2 社が持つことがあるので配列",
                  items: {
                    type: "object",
                    properties: {
                      id: str(),
                      name: str(),
                      exchange: nstr("上場先 (米国だけ)"),
                    },
                  },
                },
                source: ref("Source"),
              },
            },
            "会社",
          ),
          404: error("証券コードが見つからない (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/jobs": {
      post: {
        summary: "大きな CSV (10 万行・50 MB まで) を非同期に照合するジョブを作る",
        description:
          "企業名と住所にはそれぞれ異なる空でない列名を使います。照合に使う列名が重複する場合や、データ行の列数が見出しより多い場合は 400 を返します。末尾の列が足りない場合は空欄で補います。",
        parameters: [
          query(
            "mode",
            { type: "string", enum: ["site"] },
            "事業所照合。事業所名と住所、service_code、establishment_number、as_of が必須。address_kind と併用不可。結果は確認用の候補",
          ),
          query("name_column", { type: "string", default: "name" }, "企業名の列"),
          query(
            "address_column",
            { type: "string" },
            "住所の列。既定は見出しに address があればその列",
          ),
          {
            ...addressKindParam,
            description: `${addressKindParam.description}。すべての行に効く`,
          },
          query(
            "encoding",
            { type: "string", enum: ["utf-8", "shift_jis"], default: "utf-8" },
            "文字コード",
          ),
        ],
        requestBody: {
          required: true,
          content: { "text/csv": { schema: { type: "string" } } },
        },
        responses: {
          503: error("事業所の履歴が使用できません (operator_unavailable)"),
          202: json(ref("Job"), "作ったジョブ"),
          ...ERRORS,
          403: error(
            "Pro のキーでない (code: pro_required)。ほかにキーが止められている (code: key_suspended)、キーに登録していない Origin から呼んだ (code: origin_not_allowed)、キーでこの API を許可していない (code: api_not_allowed)",
          ),
          413: error("CSV が大きすぎる (code: payload_too_large)"),
        },
      },
    },
    "/v1/jobs/{id}": {
      get: {
        summary: "ジョブの進み具合",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          200: json(ref("Job"), "ジョブ"),
          404: error("ジョブが見つからない (code: not_found)"),
          ...ERRORS,
        },
      },
    },
    "/v1/jobs/{id}/result": {
      get: {
        summary: "ジョブの結果の CSV",
        description:
          "入力の列の後ろに legal_entity_number・status・same_name_count・resolved_name・postal_code・prefecture・city・street_number・local_government_code・name_evidence・invoice_registration_number・invoice_status・legal_entity_status・close_date・successor_legal_entity_number の15列を追加し、さらに status・same_name_count を除く13列に candidate_ を付けて同じ順で追加した CSV (UTF-8、BOM 付き)。matched の行だけに確定した法人情報を入れる。ambiguous・candidates では先頭候補の情報を candidate_legal_entity_number などの候補列だけに入れる。not_found・invalid・error の行は両方とも空欄。変更前のジョブは従来の15列を返すため、転記には必ず status が matched の行だけを使う。invoice_status は /v1/reverse の invoice.status と同じ。legal_entity_status・close_date・successor_legal_entity_number は法人の状態 (active か closed)・閉鎖日・承継先。出典はヘッダの X-Attribution (URL エンコード、複数は「 / 」で区切る)、索引のバージョンは X-Data-Version、逆引きした版は X-Reverse-Data-Version",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          200: {
            description: "結果の CSV",
            content: { "text/csv": { schema: { type: "string" } } },
          },
          404: error("ジョブが見つからない (code: not_found)"),
          409: error("照合中 (job_running) または索引変更で再投入が必要 (job_restart_required)"),
          ...ERRORS,
        },
      },
    },
  },
  components: {
    schemas,
    securitySchemes: {
      ApiKeyQuery: { type: "apiKey", in: "query", name: "key" },
      ApiKeyBearer: { type: "http", scheme: "bearer" },
    },
  },
  security: [{ ApiKeyQuery: [] }, { ApiKeyBearer: [] }, {}],
};

export const DOCS_HTML = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Queria Company Resolver API</title>
</head>
<body>
<script id="api-reference" data-url="/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.74.0"></script>
</body>
</html>`;
