import React from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/platform/queries.js';
import { RightsProvider } from '../src/platform/rights.js';
import { TableView } from '../src/features/project/TableView.js';
import { PastePrompt } from '../src/features/import/PastePrompt.js';
import HelpSheet from '../src/features/hints/HelpSheet.js';
import '../src/index.css';


const view = new URLSearchParams(location.search).get('usability');
const noop = () => {};
const members = ['Tester','Owner'].map(name => ({ name, userId: name }));
export function UsabilityFixture() {
  return (
  <QueryClientProvider client={queryClient}>
    <RightsProvider project={{ role: 'member', archived: false }}>
      {view === 'help' ? <HelpSheet view="liste" onClose={noop}/> :
       view === 'paste' ? <PastePrompt projectId="p" listId="l" text={'Demo prüfen bis 31.12.2026\nPilot planen bis 07.01.2027'} onDone={noop} onSingle={noop} onCancel={noop}/> :
       <TableView projectId="p" lists={[]} allLists={[]} statuses={[]} members={members} labels={[]} fields={[]} listFilter={['l']} onOpen={noop} meId="Tester" projectKey="DEMO"/>}
    </RightsProvider>
  </QueryClientProvider>
  );
}
