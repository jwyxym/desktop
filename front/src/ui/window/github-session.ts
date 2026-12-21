export const signInRequired : string = "GitHub sign-in required. Sign in again to reconnect.";

export const githubError = (reason : unknown) : string => {
	const message : string = reason instanceof Error ? reason.message : String(reason);
	if (message !== signInRequired && message !== "github_reauthentication_required" &&
		message !== '"github_reauthentication_required"') return message;
	window.dispatchEvent(new Event("github-auth-rejected"));
	return signInRequired;
};

export const reconnect = () : void => {
	window.dispatchEvent(new Event("github-reauthorize"));
};
