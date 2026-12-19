import {ListItem, Page, VerticalList} from '@wearables-ui-toolkit/mrbd';
import {COMMANDS, type CommandName} from '../commands';
import type {State} from '../store';

const CONTROL_COMMANDS: readonly CommandName[] = ['volume_up', 'volume_down', 'play_pause', 'home', 'back'];

// Selectable TV controls, including the volume fallback for wrist rotation.
export function ControlsScreen({state, onCommand}: {state: State; onCommand: (command: CommandName) => void}) {
  return (
    <Page headerText="TV controls" enableSystemBarInset={false} data-screen="controls">
      <VerticalList insetForHeader ariaLabel="TV controls">
        {CONTROL_COMMANDS.map(command => (
          <ListItem
            key={command}
            title={COMMANDS[command].label}
            subtitle={`${state.sentBy[command] ?? 0} sent${state.link === 'unpaired' ? ' · simulated' : ''}`}
            onClick={() => onCommand(command)}
          />
        ))}
      </VerticalList>
    </Page>
  );
}
