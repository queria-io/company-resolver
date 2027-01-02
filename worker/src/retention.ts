export const RETENTION_DAYS = 7;
const seconds = RETENTION_DAYS * 86_400;

export const expiresAt = (createdAt: string) => Date.parse(createdAt) + seconds * 1000;
