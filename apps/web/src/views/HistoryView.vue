<script setup lang="ts">
import {
  formatDurationLabel,
  type CardDiagnosticItem,
  type CardMode,
  type MasteryTier,
  type RetentionCurvePoint,
  type ReviewLogSummary,
  type ReviewStatsResponse,
} from '@recall-flow/shared';
import { ElMessage } from 'element-plus';
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiClientError } from '@/api/client';
import { fetchReviewStats, MODE_LABELS, RATING_LABELS } from '@/api/decks';
import AppShell from '@/components/AppShell.vue';
import { useMobile } from '@/composables/useMobile';

const router = useRouter();
const { isMobile } = useMobile();
const stats = ref<ReviewStatsResponse | null>(null);
const loading = ref(false);

// Matrix dimension & selected cell inspection
const matrixGroupBy = ref<'mode' | 'deck'>('mode');
const selectedCell = ref<{ rowKey: string; tier: MasteryTier } | null>(null);

// Retention curve selector ('__all__' or a specific cardId)
const selectedCurveCardId = ref<string>('__all__');

async function loadStats() {
  loading.value = true;
  try {
    stats.value = await fetchReviewStats();
    const reviewedCards =
      stats.value.diagnostics?.cards.filter((c) => c.retentionCurve.length > 0) ?? [];
    if (
      selectedCurveCardId.value !== '__all__' &&
      !reviewedCards.some((c) => c.cardId === selectedCurveCardId.value)
    ) {
      selectedCurveCardId.value = '__all__';
    }
  } catch (err) {
    ElMessage.error(err instanceof ApiClientError ? err.message : '加载记忆诊断失败');
  } finally {
    loading.value = false;
  }
}

const diagnostics = computed(() => stats.value?.diagnostics ?? null);
const allDiagCards = computed(() => diagnostics.value?.cards ?? []);

const flaggedCards = computed(() => allDiagCards.value.filter((c) => c.issues.length > 0));

const masteredRatio = computed(() => {
  const total = allDiagCards.value.length;
  if (total === 0) return 0;
  const counts = diagnostics.value?.tierCounts;
  const solid = (counts?.high_interference ?? 0) + (counts?.low_interference ?? 0);
  return Math.round((solid / total) * 100);
});

const TIER_COLUMNS: Array<{
  tier: MasteryTier;
  label: string;
  shortDesc: string;
}> = [
  { tier: 'untested', label: '未验证', shortDesc: '尚未完成首次正式回忆' },
  { tier: 'prompt_assisted', label: '待巩固 / 依赖提示', shortDesc: '近期遗漏或借助提示通过' },
  { tier: 'low_interference', label: '可脱稿回忆', shortDesc: '低/中干扰下已能零提示通过' },
  { tier: 'high_interference', label: '抗干扰稳固', shortDesc: '跨卡组混刷或长周期稳固' },
];

interface MatrixRow {
  key: string;
  label: string;
  total: number;
  buckets: Record<MasteryTier, CardDiagnosticItem[]>;
}

const matrixRows = computed<MatrixRow[]>(() => {
  const rowMap = new Map<string, MatrixRow>();

  for (const card of allDiagCards.value) {
    const key = matrixGroupBy.value === 'mode' ? card.mode : card.deckId;
    const label =
      matrixGroupBy.value === 'mode'
        ? (MODE_LABELS[card.mode] ?? card.mode)
        : card.deckName;

    let row = rowMap.get(key);
    if (!row) {
      row = {
        key,
        label,
        total: 0,
        buckets: {
          untested: [],
          prompt_assisted: [],
          low_interference: [],
          high_interference: [],
        },
      };
      rowMap.set(key, row);
    }
    row.total += 1;
    row.buckets[card.mastery.tier].push(card);
  }

  return Array.from(rowMap.values()).sort((a, b) => b.total - a.total);
});

const selectedCellCards = computed(() => {
  if (!selectedCell.value) return [];
  const row = matrixRows.value.find((r) => r.key === selectedCell.value!.rowKey);
  return row ? row.buckets[selectedCell.value.tier] : [];
});

const selectedCellTitle = computed(() => {
  if (!selectedCell.value) return '';
  const row = matrixRows.value.find((r) => r.key === selectedCell.value!.rowKey);
  const col = TIER_COLUMNS.find((c) => c.tier === selectedCell.value!.tier);
  if (!row || !col) return '';
  return `${row.label} · ${col.label}（${selectedCellCards.value.length} 条）`;
});

function toggleMatrixCell(rowKey: string, tier: MasteryTier, count: number) {
  if (count === 0) return;
  if (selectedCell.value?.rowKey === rowKey && selectedCell.value.tier === tier) {
    selectedCell.value = null;
  } else {
    selectedCell.value = { rowKey, tier };
  }
}

function cellHeatClass(tier: MasteryTier, count: number): string {
  if (count === 0) return 'is-empty';
  return `is-${tier}`;
}

// Retention curve data & SVG geometry
const curveSelectableCards = computed(() =>
  allDiagCards.value.filter((c) => c.retentionCurve.length > 0),
);

const activeCurveCard = computed<CardDiagnosticItem | null>(() => {
  if (selectedCurveCardId.value === '__all__') return null;
  return (
    curveSelectableCards.value.find((c) => c.cardId === selectedCurveCardId.value) ?? null
  );
});

const activeCurvePoints = computed<RetentionCurvePoint[]>(() => {
  if (activeCurveCard.value) return activeCurveCard.value.retentionCurve;
  return diagnostics.value?.overallCurve ?? [];
});

const SVG_W = 620;
const SVG_H = 200;
const PAD_L = 44;
const PAD_R = 24;
const PAD_T = 18;
const PAD_B = 30;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;
const MAX_DAY = 14;

function xForDay(day: number): number {
  return PAD_L + (Math.min(MAX_DAY, Math.max(0, day)) / MAX_DAY) * PLOT_W;
}

function yForProb(prob: number): number {
  return PAD_T + (1 - Math.min(1, Math.max(0, prob))) * PLOT_H;
}

const svgPlotPoints = computed(() =>
  activeCurvePoints.value.map((pt) => ({
    ...pt,
    x: Number(xForDay(pt.dayOffset).toFixed(1)),
    y: Number(yForProb(pt.retrievability).toFixed(1)),
    pct: Math.round(pt.retrievability * 100),
  })),
);

const svgLinePath = computed(() => {
  if (svgPlotPoints.value.length === 0) return '';
  return svgPlotPoints.value
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x} ${p.y}`)
    .join(' ');
});

const svgAreaPath = computed(() => {
  const pts = svgPlotPoints.value;
  if (pts.length < 2) return '';
  const baseY = yForProb(0);
  return `${svgLinePath.value} L ${pts[pts.length - 1]!.x} ${baseY} L ${pts[0]!.x} ${baseY} Z`;
});

const curveInsightText = computed(() => {
  const pts = activeCurvePoints.value;
  if (pts.length === 0) return '';
  const pNow = pts.find((p) => p.dayOffset === 0)?.retrievability ?? 1;
  const p3 = pts.find((p) => p.dayOffset === 3)?.retrievability ?? pNow;
  const p7 = pts.find((p) => p.dayOffset === 7)?.retrievability ?? p3;
  const firstDrop = pts.find((p) => p.dayOffset > 0 && p.retrievability < 0.85);
  const base = `今日预测保持率 ${Math.round(pNow * 100)}%，3 天后 ${Math.round(p3 * 100)}%，7 天后 ${Math.round(p7 * 100)}%`;
  if (firstDrop) {
    return `${base} · 预计第 ${firstDrop.dayOffset} 天跌破 85% 安全线，建议提前巩固`;
  }
  return `${base} · 未来 14 天整体保持在 85% 安全线以上`;
});

function goReviewCard(card: { cardId: string; deckId: string }) {
  void router.push({ path: `/decks/${card.deckId}/review`, query: { cardId: card.cardId } });
}

function goMixedReview() {
  void router.push('/');
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

function ratingTagType(rating: number): 'danger' | 'warning' | 'success' | 'primary' {
  if (rating === 1) return 'danger';
  if (rating === 2) return 'warning';
  if (rating === 3) return 'success';
  return 'primary';
}

function severityTagType(severity: 'high' | 'medium' | 'info'): 'danger' | 'warning' | 'primary' {
  if (severity === 'high') return 'danger';
  if (severity === 'medium') return 'warning';
  return 'primary';
}

function formatNextInterval(row: ReviewLogSummary): string {
  if (row.scheduledDays > 0) return `${row.scheduledDays} 天`;
  if (row.scheduledSec && row.scheduledSec > 0) {
    return formatDurationLabel(row.scheduledSec);
  }
  return '短时巩固';
}

function getConditionParts(row: ReviewLogSummary): string[] {
  const parts: string[] = [];
  const src = row.context?.queueSource;
  if (src === 'mixed') parts.push('跨卡组混刷');
  else if (src === 'deck') parts.push('卡组专项');
  else if (src === 'single') parts.push('单条直达');

  parts.push(row.hintLevelUsed > 0 ? `${row.hintLevelUsed}级提示` : '零提示');

  if (row.context?.inputMethod === 'typing') parts.push('键盘输入');
  else if (row.context?.inputMethod === 'voice') parts.push('语音口述');
  else if (row.context?.inputMethod === 'mixed') parts.push('语音+微调');

  if (row.context?.usedTimedPressure) parts.push('限时');
  if (row.context?.clearedWorkingMemory) parts.push('清缓存');
  if (row.context?.warmedUpWithChunks) parts.push('分段热身');
  if ((row.context?.peekCount ?? 0) > 0) parts.push(`偷看${row.context!.peekCount}次`);

  if (row.durationMs !== null && row.durationMs > 0) {
    const sec = Math.max(1, Math.round(row.durationMs / 1000));
    parts.push(formatDurationLabel(sec));
  }
  return parts;
}

onMounted(loadStats);
</script>

<template>
  <AppShell>
    <div class="rf-page-head">
      <div>
        <h1>记忆诊断</h1>
        <p class="rf-page-sub">
          定位卡壳条目、观察抗干扰能力边界，并基于 FSRS 稳定性预测未来记忆衰减
        </p>
      </div>
      <div class="rf-page-actions">
        <el-button size="small" :loading="loading" @click="loadStats">刷新</el-button>
        <el-button
          v-if="(stats?.dueCount ?? 0) > 0"
          size="small"
          type="primary"
          @click="goMixedReview"
        >
          去今日混刷 ({{ stats!.dueCount }})
        </el-button>
      </div>
    </div>

    <!-- Compact overview strip -->
    <div class="rf-kpi-grid">
      <el-card shadow="never">
        <div class="rf-kpi-label">今日待复习</div>
        <div class="rf-kpi-value rf-kpi-due">{{ stats?.dueCount ?? '-' }}</div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">今日已复习</div>
        <div class="rf-kpi-value rf-kpi-done">{{ stats?.reviewedTodayCount ?? '-' }}</div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">需重点关注</div>
        <div class="rf-kpi-value" :class="{ 'rf-kpi-warn': flaggedCards.length > 0 }">
          {{ diagnostics ? flaggedCards.length : '-' }}
        </div>
      </el-card>
      <el-card shadow="never">
        <div class="rf-kpi-label">可脱稿 / 稳固占比</div>
        <div class="rf-kpi-value rf-kpi-primary">
          {{ diagnostics ? `${masteredRatio}%` : '-' }}
        </div>
      </el-card>
    </div>

    <!-- 1. Actionable Memory Diagnostics -->
    <el-card shadow="never" class="rf-section-card">
      <template #header>
        <div class="rf-card-head">
          <span>诊断与行动建议</span>
          <span class="rf-card-head-note">
            {{
              flaggedCards.length > 0
                ? `发现 ${flaggedCards.length} 条存在记忆卡点或衰减风险`
                : '当前活跃条目状态良好'
            }}
          </span>
        </div>
      </template>

      <div v-if="flaggedCards.length === 0" class="rf-healthy-box">
        {{
          allDiagCards.length === 0
            ? '暂无活跃条目，去卡组管理新建第一条学习内容吧。'
            : '所有活跃条目暂无连续卡壳或近期跌破 85% 保持率的风险，继续按 FSRS 排期巩固即可。'
        }}
      </div>

      <div v-else class="rf-diag-list">
        <div v-for="card in flaggedCards" :key="card.cardId" class="rf-diag-row">
          <div class="rf-diag-main">
            <div class="rf-diag-title-line">
              <span class="rf-diag-title">{{ card.cardTitle || card.cardPrompt }}</span>
              <el-tag size="small" type="info" effect="plain">
                {{ MODE_LABELS[card.mode] }}
              </el-tag>
              <span class="rf-diag-deck">{{ card.deckName }}</span>
            </div>
            <div class="rf-diag-issues">
              <div
                v-for="(issue, idx) in card.issues"
                :key="`${card.cardId}-${idx}`"
                class="rf-diag-issue-item"
              >
                <el-tag size="small" :type="severityTagType(issue.severity)" effect="light">
                  {{ issue.title }}
                </el-tag>
                <span class="rf-diag-issue-detail">{{ issue.detail }}</span>
              </div>
            </div>
          </div>
          <div class="rf-diag-action">
            <el-button
              size="small"
              :type="card.issues[0]?.severity === 'high' ? 'danger' : 'primary'"
              plain
              @click="
                card.issues[0]?.actionType === 'mixed_queue'
                  ? goMixedReview()
                  : goReviewCard(card)
              "
            >
              {{ card.issues[0]?.actionLabel ?? '去复习' }}
            </el-button>
          </div>
        </div>
      </div>
    </el-card>

    <!-- 2. Interactive Personal Memory Capability Matrix -->
    <el-card shadow="never" class="rf-section-card">
      <template #header>
        <div class="rf-card-head">
          <div>
            <span>记忆能力矩阵</span>
            <span class="rf-card-head-note" style="margin-left: 8px">
              点击任意数字格子，直接展开对应条目并去补强
            </span>
          </div>
          <el-radio-group
            v-model="matrixGroupBy"
            size="small"
            @change="selectedCell = null"
          >
            <el-radio-button value="mode">按记忆模式</el-radio-button>
            <el-radio-button value="deck">按卡组</el-radio-button>
          </el-radio-group>
        </div>
      </template>

      <el-empty v-if="matrixRows.length === 0" description="暂无条目可生成能力矩阵" :image-size="60" />

      <div v-else class="rf-matrix-wrap">
        <table class="rf-matrix-table">
          <thead>
            <tr>
              <th class="rf-matrix-dim">{{ matrixGroupBy === 'mode' ? '记忆模式' : '卡组' }}</th>
              <th v-for="col in TIER_COLUMNS" :key="col.tier" :title="col.shortDesc">
                <div>{{ col.label }}</div>
                <div class="rf-matrix-col-sub">
                  共 {{ diagnostics?.tierCounts[col.tier] ?? 0 }}
                </div>
              </th>
              <th class="rf-matrix-total-col">合计</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in matrixRows" :key="row.key">
              <td class="rf-matrix-row-label">{{ row.label }}</td>
              <td v-for="col in TIER_COLUMNS" :key="col.tier" class="rf-matrix-cell-td">
                <button
                  type="button"
                  class="rf-matrix-cell"
                  :class="[
                    cellHeatClass(col.tier, row.buckets[col.tier].length),
                    {
                      'is-selected':
                        selectedCell?.rowKey === row.key && selectedCell?.tier === col.tier,
                    },
                  ]"
                  :disabled="row.buckets[col.tier].length === 0"
                  @click="toggleMatrixCell(row.key, col.tier, row.buckets[col.tier].length)"
                >
                  {{ row.buckets[col.tier].length }}
                </button>
              </td>
              <td class="rf-matrix-total">{{ row.total }}</td>
            </tr>
          </tbody>
        </table>

        <div v-if="selectedCell && selectedCellCards.length > 0" class="rf-matrix-drawer">
          <div class="rf-matrix-drawer-head">
            <strong>{{ selectedCellTitle }}</strong>
            <el-button size="small" text @click="selectedCell = null">收起</el-button>
          </div>
          <div class="rf-matrix-card-list">
            <div v-for="card in selectedCellCards" :key="card.cardId" class="rf-matrix-card-item">
              <div class="rf-matrix-card-info">
                <span class="rf-matrix-card-name">{{ card.cardTitle || card.cardPrompt }}</span>
                <span class="rf-matrix-card-meta">
                  {{ matrixGroupBy === 'mode' ? card.deckName : MODE_LABELS[card.mode] }}
                  · {{ card.mastery.evidenceSummary }}
                </span>
              </div>
              <el-button size="small" type="primary" plain @click="goReviewCard(card)">
                去复习
              </el-button>
            </div>
          </div>
        </div>
      </div>
    </el-card>

    <!-- 3. FSRS 14-Day Predicted Retention Curve -->
    <el-card shadow="never" class="rf-section-card">
      <template #header>
        <div class="rf-card-head">
          <div>
            <span>FSRS 未来 14 天保持率预测曲线</span>
            <span class="rf-card-head-note" style="margin-left: 8px">
              基于真实记忆稳定性 S 计算，非固定艾宾浩斯示意图
            </span>
          </div>
          <el-select
            v-if="curveSelectableCards.length > 0"
            v-model="selectedCurveCardId"
            size="small"
            style="width: 220px"
          >
            <el-option
              :label="`全部已学条目均值（${curveSelectableCards.length} 条）`"
              value="__all__"
            />
            <el-option
              v-for="card in curveSelectableCards"
              :key="card.cardId"
              :label="`${card.cardTitle || card.cardPrompt.slice(0, 16)}（S=${card.schedule.stability.toFixed(1)}天）`"
              :value="card.cardId"
            />
          </el-select>
        </div>
      </template>

      <div v-if="activeCurvePoints.length === 0" class="rf-healthy-box">
        尚无已完成正式回忆的条目。完成至少 1 次正式复习后，将基于真实 FSRS 稳定性自动生成个人记忆衰减预测曲线。
      </div>

      <div v-else class="rf-curve-wrap">
        <svg
          class="rf-curve-svg"
          :viewBox="`0 0 ${SVG_W} ${SVG_H}`"
          role="img"
          aria-label="FSRS 未来 14 天记忆保持率预测曲线"
        >
          <!-- Horizontal reference lines -->
          <g v-for="pct in [100, 85, 50, 0]" :key="pct">
            <line
              :x1="PAD_L"
              :x2="SVG_W - PAD_R"
              :y1="yForProb(pct / 100)"
              :y2="yForProb(pct / 100)"
              :stroke="pct === 85 ? '#f59e0b' : '#e5e7eb'"
              :stroke-dasharray="pct === 85 ? '5 4' : undefined"
              stroke-width="1"
            />
            <text
              :x="PAD_L - 8"
              :y="yForProb(pct / 100) + 4"
              text-anchor="end"
              font-size="11"
              :fill="pct === 85 ? '#d97706' : '#9ca3af'"
            >
              {{ pct }}%
            </text>
          </g>

          <!-- 85% safety line label -->
          <text
            :x="SVG_W - PAD_R"
            :y="yForProb(0.85) - 5"
            text-anchor="end"
            font-size="10"
            fill="#d97706"
          >
            85% 巩固安全线
          </text>

          <!-- Area + Line -->
          <path :d="svgAreaPath" fill="rgba(59, 130, 246, 0.10)" />
          <path
            :d="svgLinePath"
            fill="none"
            stroke="#3b82f6"
            stroke-width="2.2"
            stroke-linejoin="round"
            stroke-linecap="round"
          />

          <!-- Data points + X axis labels -->
          <g v-for="pt in svgPlotPoints" :key="pt.dayOffset">
            <circle
              :cx="pt.x"
              :cy="pt.y"
              r="4"
              :fill="pt.pct < 85 ? '#ef4444' : '#3b82f6'"
              stroke="#ffffff"
              stroke-width="1.5"
            />
            <text
              :x="pt.x"
              :y="Math.max(12, pt.y - 9)"
              text-anchor="middle"
              font-size="11"
              font-weight="600"
              :fill="pt.pct < 85 ? '#dc2626' : '#1d4ed8'"
            >
              {{ pt.pct }}%
            </text>
            <text
              :x="pt.x"
              :y="SVG_H - 8"
              text-anchor="middle"
              font-size="11"
              fill="#6b7280"
            >
              {{ pt.dayOffset === 0 ? '今天' : `${pt.dayOffset}天` }}
            </text>
          </g>
        </svg>

        <div class="rf-curve-footer">
          <span class="rf-curve-insight">{{ curveInsightText }}</span>
          <el-button
            v-if="activeCurveCard"
            size="small"
            type="primary"
            plain
            @click="goReviewCard(activeCurveCard)"
          >
            立即复习此条目
          </el-button>
        </div>
      </div>
    </el-card>

    <!-- 4. Clean Recent Review Log Table (fixed column widths, zero overflow/clipping) -->
    <el-card shadow="never" class="rf-section-card">
      <template #header>
        <div class="rf-card-head">
          <span>最近复习记录</span>
          <span class="rf-card-head-note">悬停评级可查看自动判分依据，点击条目可直达复习</span>
        </div>
      </template>

      <el-empty v-if="!stats || stats.recentLogs.length === 0" description="暂无复习记录" :image-size="60" />

      <!-- Mobile card stream (< 640px): zero horizontal scrolling -->
      <div v-else-if="isMobile" class="rf-mobile-log-list">
        <div v-for="row in stats.recentLogs" :key="row.id" class="rf-mobile-log-card">
          <div class="rf-mobile-log-top">
            <button
              type="button"
              class="rf-log-card-link rf-mobile-log-title"
              @click="goReviewCard({ cardId: row.cardId, deckId: row.deckId })"
            >
              {{ row.cardTitle || row.cardPrompt }}
            </button>
            <el-tag :type="ratingTagType(row.rating)" size="small">
              {{ RATING_LABELS[row.rating] ?? row.rating }}
            </el-tag>
          </div>
          <div class="rf-mobile-log-meta">
            <span>{{ formatTime(row.reviewedAt) }}</span>
            <span>· {{ row.deckName }}</span>
            <span>· {{ MODE_LABELS[row.mode as CardMode] ?? row.mode }}</span>
            <span>· 下次 {{ formatNextInterval(row) }}</span>
          </div>
          <div v-if="row.ratingReason" class="rf-mobile-log-reason">
            {{ row.ratingReason }}
          </div>
          <div class="rf-cond-list">
            <span
              v-for="(part, idx) in getConditionParts(row)"
              :key="idx"
              class="rf-cond-chip"
            >
              {{ part }}
            </span>
          </div>
        </div>
      </div>

      <el-table v-else :data="stats.recentLogs" size="small" style="width: 100%" class="rf-log-table">
        <el-table-column label="时间" width="102">
          <template #default="{ row }">
            <span class="rf-nowrap">{{ formatTime(row.reviewedAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="deckName" label="卡组" min-width="124" show-overflow-tooltip />
        <el-table-column label="条目" min-width="116" show-overflow-tooltip>
          <template #default="{ row }">
            <button
              type="button"
              class="rf-log-card-link"
              @click="goReviewCard({ cardId: row.cardId, deckId: row.deckId })"
            >
              {{ row.cardTitle || row.cardPrompt }}
            </button>
          </template>
        </el-table-column>
        <el-table-column label="模式" width="76">
          <template #default="{ row }">
            <span class="rf-nowrap">{{ MODE_LABELS[row.mode as CardMode] ?? row.mode }}</span>
          </template>
        </el-table-column>
        <el-table-column label="评级" width="98">
          <template #default="{ row }">
            <el-tooltip
              v-if="row.ratingReason"
              :content="row.ratingReason"
              placement="top"
              :show-after="150"
            >
              <el-tag :type="ratingTagType(row.rating)" size="small" style="cursor: help">
                {{ RATING_LABELS[row.rating] ?? row.rating }}
              </el-tag>
            </el-tooltip>
            <el-tag v-else :type="ratingTagType(row.rating)" size="small">
              {{ RATING_LABELS[row.rating] ?? row.rating }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="回忆条件" min-width="205">
          <template #default="{ row }">
            <div class="rf-cond-list">
              <span
                v-for="(part, idx) in getConditionParts(row)"
                :key="idx"
                class="rf-cond-chip"
              >
                {{ part }}
              </span>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="下次间隔" width="80">
          <template #default="{ row }">
            <span class="rf-nowrap">{{ formatNextInterval(row) }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </AppShell>
</template>

<style scoped>
.rf-page-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.rf-page-head h1 {
  margin: 0 0 4px;
  font-size: 22px;
}

.rf-page-sub {
  margin: 0;
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-page-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.rf-page-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.rf-kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
}

.rf-kpi-label {
  font-size: 13px;
  color: var(--rf-text-muted);
  margin-bottom: 6px;
}

.rf-kpi-value {
  font-size: 26px;
  font-weight: 700;
}

.rf-kpi-due {
  color: #f56c6c;
}

.rf-kpi-done {
  color: #67c23a;
}

.rf-kpi-warn {
  color: #e6a23c;
}

.rf-kpi-primary {
  color: #409eff;
}

.rf-section-card {
  margin-top: 16px;
}

.rf-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  font-weight: 600;
}

.rf-card-head-note {
  font-size: 12px;
  font-weight: 400;
  color: var(--rf-text-muted);
}

.rf-healthy-box {
  padding: 12px 14px;
  background: #f9fafb;
  border-radius: 6px;
  font-size: 13px;
  color: var(--rf-text-muted);
}

.rf-diag-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rf-diag-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 12px 14px;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
  background: #fcfcfd;
}

.rf-diag-main {
  flex: 1;
  min-width: 0;
}

.rf-diag-title-line {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.rf-diag-title {
  font-size: 14px;
  font-weight: 600;
  color: #111827;
}

.rf-diag-deck {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-diag-issues {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rf-diag-issue-item {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.rf-diag-issue-detail {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-diag-action {
  flex-shrink: 0;
}

.rf-matrix-wrap {
  width: 100%;
  overflow-x: auto;
}

.rf-matrix-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.rf-matrix-table th {
  padding: 8px 10px;
  text-align: center;
  font-weight: 600;
  color: #374151;
  border-bottom: 1px solid var(--rf-border);
}

.rf-matrix-table th.rf-matrix-dim {
  text-align: left;
  width: 140px;
}

.rf-matrix-table th.rf-matrix-total-col {
  width: 64px;
}

.rf-matrix-col-sub {
  font-size: 11px;
  font-weight: 400;
  color: var(--rf-text-muted);
  margin-top: 2px;
}

.rf-matrix-table td {
  padding: 8px 6px;
  border-bottom: 1px solid #f3f4f6;
}

.rf-matrix-row-label {
  font-weight: 500;
  color: #1f2937;
  padding-left: 10px !important;
}

.rf-matrix-cell-td {
  text-align: center;
}

.rf-matrix-cell {
  min-width: 44px;
  height: 30px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}

.rf-matrix-cell.is-empty {
  background: #f9fafb;
  color: #d1d5db;
  cursor: default;
  font-weight: 400;
}

.rf-matrix-cell.is-untested {
  background: #f3f4f6;
  color: #4b5563;
  border-color: #e5e7eb;
}

.rf-matrix-cell.is-prompt_assisted {
  background: #fffbeb;
  color: #b45309;
  border-color: #fde68a;
}

.rf-matrix-cell.is-low_interference {
  background: #eff6ff;
  color: #1d4ed8;
  border-color: #bfdbfe;
}

.rf-matrix-cell.is-high_interference {
  background: #f0fdf4;
  color: #15803d;
  border-color: #bbf7d0;
}

.rf-matrix-cell:not(.is-empty):hover {
  transform: translateY(-1px);
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}

.rf-matrix-cell.is-selected {
  outline: 2px solid #2563eb;
  outline-offset: 1px;
}

.rf-matrix-total {
  text-align: center;
  color: var(--rf-text-muted);
  font-weight: 600;
}

.rf-matrix-drawer {
  margin-top: 12px;
  padding: 12px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
}

.rf-matrix-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 13px;
  color: #1f2937;
}

.rf-matrix-card-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rf-matrix-card-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
}

.rf-matrix-card-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rf-matrix-card-name {
  font-size: 13px;
  font-weight: 600;
  color: #111827;
}

.rf-matrix-card-meta {
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-curve-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rf-curve-svg {
  width: 100%;
  max-height: 210px;
  display: block;
}

.rf-curve-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px solid #f3f4f6;
}

.rf-curve-insight {
  font-size: 13px;
  color: #374151;
}

.rf-nowrap {
  white-space: nowrap;
}

.rf-log-card-link {
  padding: 0;
  border: none;
  background: transparent;
  color: #1f2937;
  font: inherit;
  cursor: pointer;
  text-align: left;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: inline-block;
  vertical-align: bottom;
}

.rf-log-card-link:hover {
  color: #409eff;
  text-decoration: underline;
}

.rf-cond-list {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
}

.rf-cond-chip {
  font-size: 12px;
  color: var(--rf-text-muted);
  background: #f3f4f6;
  padding: 1px 6px;
  border-radius: 4px;
  white-space: nowrap;
}

.rf-mobile-log-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rf-mobile-log-card {
  padding: 10px 12px;
  border: 1px solid var(--rf-border);
  border-radius: 8px;
  background: #fcfcfd;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rf-mobile-log-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rf-mobile-log-title {
  font-size: 14px;
  font-weight: 600;
}

.rf-mobile-log-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  font-size: 12px;
  color: var(--rf-text-muted);
}

.rf-mobile-log-reason {
  font-size: 12px;
  color: #4b5563;
  line-height: 1.5;
}

@media (max-width: 640px) {
  .rf-page-head h1 {
    font-size: 19px;
  }

  .rf-kpi-grid {
    grid-template-columns: repeat(2, 1fr);
    gap: 8px;
  }

  .rf-kpi-value {
    font-size: 22px;
  }

  .rf-diag-row {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .rf-diag-action :deep(.el-button) {
    width: 100%;
  }

  .rf-matrix-table {
    font-size: 12px;
  }

  .rf-matrix-table th,
  .rf-matrix-table td {
    padding: 6px 4px;
  }

  .rf-matrix-table th.rf-matrix-dim {
    width: 78px;
  }

  .rf-matrix-cell {
    min-width: 34px;
    height: 30px;
  }

  .rf-card-head :deep(.el-select) {
    width: 100% !important;
  }
}
</style>
