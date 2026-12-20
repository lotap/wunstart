/**
 * Kept as the target of `components.json` `aliases.utils`: the shadcn CLI
 * requires the alias, and after `migrate cn` the standard utility is a direct
 * re-export. App code imports `cn` directly from the package.
 */
export {cn} from 'cn'
