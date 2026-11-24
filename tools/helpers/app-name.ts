// The app name as a deployable slug (workers.dev subdomain). app-identity's
// flag, prompt, and rename paths, branch-env's prerequisite check, and
// validate-setup's names check all enforce the same rule, so it lives apart from
// any of them. A second, unrelated rule does not belong here (AGENTS.md Placement).

/** Null when the value is a deployable app slug, else the reason it is not. */
export function isValidSlug(value: string): string | null {
	// 63 chars: the workers.dev subdomain cap, binding where npm's 214 is not. A longer alphabet-clean
	// name would pass here and fail at deploy instead.
	if (value.length > 63) {
		return 'keep it to 63 characters or fewer (workers.dev subdomain cap)'
	}

	// Trailing hyphens are rejected too: npm tolerates them but worker
	// names (Cloudflare) must end alphanumeric, so allowing `foo-` here
	// just moves the failure to deploy.
	if (value === '' || /[^a-z0-9-]/.test(value) || value.startsWith('-') || value.endsWith('-')) {
		return 'use lowercase letters, digits, and hyphens, starting with a letter or digit and not ending with a hyphen'
	}

	return null
}
