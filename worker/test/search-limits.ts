import { limits as defaults } from "../src/search-limits";

// 小さな fixture では 3 法人以上に現れる語を地域検索に回す。
export const limits = { ...defaults, nationalDfLimit: 2 };
