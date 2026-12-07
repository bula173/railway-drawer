/**
 * @file review-author.ts
 * @brief Who writes a review comment / status: the Cloudflare Access email when the app runs behind
 *        Access (access-identity.ts), else the name set in the Review panel (localStorage
 *        `rd.review.author`), else "Anonymous".
 */
import { currentAccessIdentity } from '../access-identity';
import { readItem, writeItem } from '../../core/safe-storage';
import { STORAGE_KEYS } from '../../core/storage-keys';

/** The name stored in the Review panel ('' = none). */
export function storedReviewerName(): string {
  return (readItem(STORAGE_KEYS.reviewAuthor) ?? '').trim().slice(0, 200);
}

export function setStoredReviewerName(name: string): void {
  writeItem(STORAGE_KEYS.reviewAuthor, name.trim().slice(0, 200));
}

/** Whether the author comes from Cloudflare Access (the name field is then read-only). */
export function isAccessAuthor(): boolean {
  return currentAccessIdentity() !== null;
}

/** The author of new comments and statuses. */
export function reviewAuthor(): string {
  return currentAccessIdentity()?.email || storedReviewerName() || 'Anonymous';
}
