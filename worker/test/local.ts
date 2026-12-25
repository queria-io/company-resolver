import fixtures from "virtual:index-fixture";

/** 試験の索引 (test/fixture) を作った FDL のバージョン */
export const LOCAL = "019a3c4e-0000-7000-8000-000000000000";

const { revision } = JSON.parse(new TextDecoder().decode(fixtures["assets/data/version.json"]));
/** 試験の索引の、目録以外のファイルの置き場。SDB はビルドごとに別のフォルダに置く */
export const BUILD = `assets/data/${revision.slice(0, 16)}/`;
