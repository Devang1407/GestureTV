import type {Ref} from 'react';
import {Page, Panel, ScrollView, TextColor, TextStyle, TextView} from '@wearables-ui-toolkit/mrbd';
import type {State} from '../store';
import {Eyebrow, Field} from './text';

// Direct Navigation screen. Arrow/Enter keys are mapped in input.ts.
export function DirectScreen({state, surfaceRef, dragMode = false}: {state: State; surfaceRef: Ref<HTMLDivElement>; dragMode?: boolean}) {
  return (
    <Page headerText="Direct nav" headerMetadata={dragMode ? 'Drag mode' : 'Back exits'} enableSystemBarInset={false} data-screen="direct">
      <ScrollView insetForHeader ariaLabel="Direct navigation">
        <Panel width="100%">
          <div className="direct-inset">
            <div
              ref={surfaceRef}
              className="field"
              tabIndex={0}
              role="application"
              aria-label={`Direct navigation. Swipe to move, pinch to select${dragMode ? ', pinch and drag left for TV Back' : ''}, Back to exit.`}>
              <Eyebrow>LAST COMMAND</Eyebrow>
              <TextView as="p" textStyle={TextStyle.BODY2_EMPHASIZED}>{state.lastCommand}</TextView>
              {state.paused && (
                <TextView as="p" textStyle={TextStyle.BODY2}>Paused until this page has focus.</TextView>
              )}
            </div>
            <Field label="LAST GESTURE" value={state.lastGesture} />
            <Field label="COMMANDS" value={`${state.commands} sent · ${state.dropped} dropped`} />
            <div className="field">
              <Eyebrow>{`INPUT LOG · ${state.events} EVENTS`}</Eyebrow>
              {state.log.slice(0, 2).map(entry => (
                <TextView key={entry.id} as="p" textStyle={TextStyle.META2} textColor={TextColor.SECONDARY}>
                  {entry.deltaMs === null ? entry.text : `${entry.text} +${entry.deltaMs} ms`}
                </TextView>
              ))}
            </div>
          </div>
        </Panel>
      </ScrollView>
    </Page>
  );
}
