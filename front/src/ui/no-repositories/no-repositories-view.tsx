import * as React from 'react';
import { UiView } from '../ui-view';
import { Button } from '../lib/button';
import { Octicon, OcticonSymbol, repoClone, fileDirectory, repo, lightBulb } from '../octicons';
import { repositoryMenu } from '../repositories-list/repositories-list';
import WelcomeLeftTopImageUri from '../../../static/common/welcome-illustration-left-top.svg';
import WelcomeLeftBottomImageUri from '../../../static/common/welcome-illustration-left-bottom.svg';

export interface RepositoryActions {
	onRemove : (path : string) => void;
	onOpen : (path : string) => void;
	onAdd : () => void;
	onCreate : () => void;
	repositories : string[];
	onClone : () => void;
	onSecret : (path : string, target : string) => void;
	onRefresh : () => void;
	targets : Map<string, string | null>;
	message : string;
}

export class NoRepositoriesView extends React.Component<RepositoryActions> {
	public render() {
		return (
			<UiView id="no-repositories">
				<section aria-label="Let's get started!">
					<header>
						<h1>Let's get started!</h1>
						<p>Create a repository, add a local one, or clone one to start collaborating</p>
					</header>

					<div className="content">
						<div className="content-pane">
							<div className="button-group">
								{this.renderButtonGroupButton(repoClone, 'Clone a repository from the Internet...', this.props.onClone)}
								{this.renderButtonGroupButton(fileDirectory, 'Add an existing repository from your local drive…', this.props.onAdd)}
								{this.renderButtonGroupButton(repo, 'Create a new repository on your local drive…', this.props.onCreate)}
							</div>
							{this.props.repositories.length > 0 && <section className="saved-repositories">
								<strong>Local repositories</strong>
								{this.props.repositories.map((path : string) : React.JSX.Element =>
									<div key={path} className="repository-entry" onContextMenu={(event : React.MouseEvent) : void => repositoryMenu(event, path, this.props)}>
										<Button onClick={() : void => this.props.onOpen(path)}>{path}</Button>
										<Button ariaLabel={"Remove " + path} onClick={() : void => this.props.onRemove(path)}>Remove…</Button>
									</div>)}
							</section>}
							<div className="drag-drop-info" role="status">
								<Octicon symbol={lightBulb} />
								<div>{this.props.message || 'Leave depth empty to clone the full history.'}</div>
							</div>
						</div>
					</div>

					<img
						className="no-repositories-graphic-top"
						src={WelcomeLeftTopImageUri}
						alt=""
					/>
					<img
						className="no-repositories-graphic-bottom"
						src={WelcomeLeftBottomImageUri}
						alt=""
					/>
				</section>
			</UiView>
		);
	}
	private renderButtonGroupButton(
		symbol: OcticonSymbol,
		title: string,
		onClick: () => void,
		type?: 'submit',
		autoFocus?: boolean
	) {
		return (
			<span>
				<Button onClick={onClick} type={type} autoFocus={autoFocus}>
					<Octicon symbol={symbol} />
					<div>{title}</div>
				</Button>
			</span>
		);
	}
}
