import {lockScopeKey} from '#/db/helpers/lock-scopes-fns.ts'

/** Transaction advisory-lock key for one recovery-anchor address. */
export const emailAnchorScope = (email: string) => lockScopeKey('email_anchor', email.toLowerCase())
