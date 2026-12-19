import {useState, useSyncExternalStore} from 'react';
import {InputTextView, Page, Panel, ScrollView, TextStyle, TextView} from '@wearables-ui-toolkit/mrbd';
import {normalizeCode, pair} from '../relay';
import {store} from '../store';
import {Field} from './text';

const LINK_TEXT = {
  unpaired: 'Not paired',
  connecting: 'Paired · connecting',
  mac_offline: 'Paired · Mac offline',
  ready: 'Paired · connected',
} as const;

export function PairScreen() {
  const {link, tv} = useSyncExternalStore(store.subscribe, store.get);
  const [code, setCode] = useState('');
  const [message, setMessage] = useState('Get a pairing code from your TV or Mac.');
  const [busy, setBusy] = useState(false);

  const submit = async (input: string) => {
    if (busy) return;
    const normalized = normalizeCode(input);
    if (!normalized) {
      setMessage('Enter the 8 digits shown on the Mac.');
      return;
    }
    setBusy(true);
    setMessage('Pairing…');
    const result = await pair(normalized);
    setBusy(false);
    setCode('');
    setMessage(result.ok ? 'Paired. Use Direct nav to control the TV.' : result.error);
  };

  return (
    <Page headerText="Pair TV" enableSystemBarInset={false} data-screen="pair">
      <div className="action-page-shell">
        <ScrollView insetForHeader tabIndex={0} ariaLabel="Pairing status">
          <Panel width="100%">
            <div className="direct-inset">
              <TextView as="p" textStyle={TextStyle.BODY2_EMPHASIZED}>{message}</TextView>
              <Field label="STATUS" value={LINK_TEXT[link]} />
              {tv && <Field label="TV" value={tv} />}
              <Field label="TV CODE" value="Receiver app → Show pairing code" />
            </div>
          </Panel>
        </ScrollView>
        <div className="action-dock">
          <InputTextView
            text={code}
            hint="8-digit pairing code"
            onTextChange={setCode}
            onSend={value => void submit(value)}
            showActionButton
            actionLabel="Pair"
            showLoader={busy}
            loadingLabel="Pairing"
            inputProps={{'aria-label': 'Pairing code', inputMode: 'numeric', autoComplete: 'off', spellCheck: false}}
          />
        </div>
      </div>
    </Page>
  );
}
