import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

/**
 * Frontend variant of the shared warehouse-systems layout: no DDD pack, no API
 * reference (the web app has no bounded-context model or API of its own).
 */
const sidebars: SidebarsConfig = {
  docsSidebar: [
    {
      type: 'category',
      label: 'Overview',
      collapsed: false,
      link: {type: 'doc', id: 'overview/introduction'},
      items: ['overview/architecture', 'overview/quickstart', 'overview/offline-and-idempotency', 'overview/receiving-flow', 'overview/yard-flow', 'overview/station-flow', 'overview/equipment-flow', 'overview/count-flow'],
    },
    {
      type: 'category',
      label: 'Operations',
      items: ['operations/configuration', 'operations/runbook', 'operations/troubleshooting'],
    },
    {
      type: 'category',
      label: 'Development',
      items: ['development/testing'],
    },
    {
      type: 'category',
      label: 'Ecosystem',
      items: ['ecosystem/integration', 'ecosystem/api-contract'],
    },
    {
      type: 'category',
      label: 'Decisions',
      items: ['adr/0001-adopt-fleet-rest-api-guideline', 'adr/0002-equipment-sign-on-in-the-floor-client', 'adr/0003-short-pick-report-and-bin-counts'],
    },
  ],
};

export default sidebars;
