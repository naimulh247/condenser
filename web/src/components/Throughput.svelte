<script lang="ts">
  import { live } from '../lib/live.svelte';
  import ThroughputChart from './ThroughputChart.svelte';

  const meta = $derived(live.statsMeta);
  const netNote = $derived(
    meta?.log === 'missing' ? '· LANCache log not found' : meta?.log === 'unreadable' ? '· LANCache log not readable' : '',
  );
  const diskNote = $derived(meta && !meta.disk ? '· not available on this host' : meta?.disk ? `· ${meta.disk.device}` : '');
</script>

<section class="card grid grid-cols-1 gap-6 p-5 lg:grid-cols-2">
  <ThroughputChart
    title="Network"
    note={netNote}
    points={live.stats}
    unit="Mbps"
    toUnit={(b) => (b * 8) / 1e6}
    floor={10}
    series={[
      { key: 'internet', label: 'From internet', color: 'var(--series-1)' },
      { key: 'lan', label: 'To LAN clients', color: 'var(--series-2)' },
    ]}
  />
  <ThroughputChart
    title="Cache disk"
    note={diskNote}
    points={live.stats}
    unit="MB/s"
    toUnit={(b) => b / 1e6}
    floor={5}
    series={[
      { key: 'diskWrite', label: 'Write', color: 'var(--series-1)' },
      { key: 'diskRead', label: 'Read', color: 'var(--series-2)' },
    ]}
  />
</section>
