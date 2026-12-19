import * as React from 'react';
import { TabBarItem } from './tab-bar-item';
import { TabBarType } from './tab-bar-type';
export { TabBarType } from './tab-bar-type';


interface ITabBarProps {
	/** The currently selected tab. */
	readonly selectedIndex: number;

	/** A function which is called when a tab is clicked on. */
	readonly onTabClicked: (index: number) => void;

	/** The type of TabBar controlling its style */
	readonly type?: TabBarType;

}

/**
 * The tab bar component.
 *
 * Set `children` to an array of JSX.Elements to represent the tab bar items.
 */
export class TabBar extends React.Component<React.PropsWithChildren<ITabBarProps>, {}> {
	private readonly tabRefsByIndex = new Map<number, HTMLButtonElement>();

	public render() {
		const { type } = this.props;

		return (
			<div
				className={
					'tab-bar ' +
					(type === TabBarType.Switch
						? 'switch'
						: type === TabBarType.Vertical
						? 'vertical'
						: 'tabs')
				}
				role="tablist"
			>
				{this.renderItems()}
			</div>
		);
	}

	private onSelectAdjacentTab = (
		direction: 'next' | 'previous',
		index: number
	) => {
		const children = React.Children.toArray(this.props.children);

		if (children.length === 0) {
			return;
		}

		const delta = direction === 'next' ? 1 : -1;

		// http://javascript.about.com/od/problemsolving/a/modulobug.htm
		const nextTabIndex = (index + delta + children.length) % children.length;

		const button = this.tabRefsByIndex.get(nextTabIndex);

		if (button) {
			button.focus();
		}

		this.props.onTabClicked(nextTabIndex);
	};

	private onTabClicked = (index: number) => {
		this.props.onTabClicked(index);
	};

	private onTabRef = (index: number, ref: HTMLButtonElement | null) => {
		if (!ref) {
			this.tabRefsByIndex.delete(index);
		} else {
			this.tabRefsByIndex.set(index, ref);
		}
	};

	private renderItems() {
		const { type, selectedIndex } = this.props;
		const children = React.Children.toArray(this.props.children);

		return children.map((child, index) => {
			const selected = index === selectedIndex;
			return (
				<React.Fragment key={index}>
					<TabBarItem
						selected={selected}
						index={index}
						onClick={this.onTabClicked}
						onSelectAdjacent={this.onSelectAdjacentTab}
						onButtonRef={this.onTabRef}
						type={type}
					>
						{child}
					</TabBarItem>
					{type === TabBarType.Switch && index < children.length - 1 && (
						<div className="tab-bar-separator" />
					)}
				</React.Fragment>
			);
		});
	}
}
