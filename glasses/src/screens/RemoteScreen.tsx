import {Button, ButtonGroup, Page, Panel, ScrollView, TextStyle, TextView} from '@wearables-ui-toolkit/mrbd';
import type {State} from '../store';
import {Eyebrow, Field} from './text';

const STATUS = {
  unpaired: {title: 'Mock TV · not paired', detail: 'Commands are simulated. Pair TV to control it.'},
  connecting: {title: 'Fire TV · connecting', detail: 'Reaching your Mac through the relay.'},
  mac_offline: {title: 'Fire TV · Mac offline', detail: 'Start the bridge and connector on the Mac.'},
  ready: {title: 'Fire TV · connected', detail: 'Gestures control your TV.'},
} as const;

interface Props {
  state: State;
  onDirect: () => void;
  onControls: () => void;
  onPair: () => void;
  onReset: () => void;
}

export function RemoteScreen({state, onDirect, onControls, onPair, onReset}: Props) {
  return (
    <Page headerText="GestureTV" enableSystemBarInset={false} data-screen="remote">
      <div className="action-page-shell">
        <ScrollView insetForHeader tabIndex={0} ariaLabel="TV remote status">
          <Panel width="100%">
            <div className="content-inset">
              <div className="field">
                <Eyebrow>STATUS</Eyebrow>
                <TextView as="p" textStyle={TextStyle.BODY2_EMPHASIZED}>{STATUS[state.link].title}</TextView>
                <TextView as="p" textStyle={TextStyle.BODY2}>{STATUS[state.link].detail}</TextView>
              </div>
              <Field label="LAST GESTURE" value={state.lastGesture} />
              <Field label="LAST COMMAND" value={state.lastCommand} />
              <Field label="INPUT EVENTS" value={`${state.events} received`} />
              <Field label="COMMANDS" value={`${state.commands} sent · ${state.dropped} dropped`} />
              <Field label="WRIST SENSOR API" value={`${state.wristSensor} · not used`} />
            </div>
          </Panel>
        </ScrollView>
        <div className="action-dock">
          <ButtonGroup>
            <Button title="Direct nav" onClick={onDirect} />
            <Button title="TV controls" onClick={onControls} />
            <Button title="Pair TV" onClick={onPair} />
            <Button title="Reset" onClick={onReset} />
          </ButtonGroup>
        </div>
      </div>
    </Page>
  );
}
