type WebsiteEnv = import('./infra/website.ts').WebsiteEnv

declare namespace Cloudflare {
	interface Env extends WebsiteEnv {}
}
