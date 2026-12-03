/* global window, document, fetch */
/**
 * Aba "Kit real": roda o pipeline de verdade (via /api/*, veja api.ts) e mostra, por etapa, o dado cru que entrou e saiu.
 * Sem build, sem módulos. Se a API não existir (ex.: página aberta por duplo clique), a aba explica como habilitar.
 */
(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) =>
    String(s).replace(
      /[&<>"]/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c],
    );

  // Etapas do diagrama (mesmos ids de src/api.ts) com a explicação didática de cada uma.
  const STAGES = [
    {
      id: 'SRC',
      moment: 1,
      name: 'Fonte dos dados',
      what: 'De onde vêm as receitas e a tabela nutricional: data.ts (file) ou o Postgres (db). Com PACK_DATA_DIR, a TACO amplia a tabela de calorias; o que já existe na base prevalece (e mantém os alérgenos).',
    },
    {
      id: 'PACK',
      moment: 1,
      name: 'Pack pronto',
      what: 'Receitas, guardrails, validator e prompts reunidos em um único objeto tipado. É montado uma vez, ao iniciar, e não consulta nada depois.',
    },
    {
      id: 'EMB',
      moment: 2,
      name: 'Embeddings',
      what: 'Transforma texto em vetor (Gemini). Roda na indexação (uma vez por receita) e na consulta (uma vez, para o pedido).',
    },
    {
      id: 'VEC',
      moment: 2,
      name: 'knowledge_vectors',
      what: 'O índice no pgvector. É um derivado do pack: gravado na indexação e só LIDO na consulta (RETRIEVE).',
    },
    {
      id: 'PRE',
      moment: 3,
      name: 'Guardrail pre',
      what: 'Política aplicada ao pedido antes de qualquer chamada ao modelo: se menciona um alérgeno declarado, bloqueia e não gasta tokens.',
    },
    {
      id: 'RET',
      moment: 3,
      name: 'Retrieve',
      what: 'Embeda o pedido e busca as K receitas mais parecidas por cosseno. Elas viram exemplos no prompt (dado, nunca instrução).',
    },
    {
      id: 'GEN',
      moment: 3,
      name: 'Gerar',
      what: 'O prompt (instruções + exemplos + pedido) vai ao Gemini, que devolve um JSON. O prompt e a resposta crus aparecem aqui.',
    },
    {
      id: 'VAL',
      moment: 3,
      name: 'Validar',
      what: 'Schema (Zod) e validator de calorias. Se reprovar, o erro volta ao prompt e o modelo tenta de novo (até 3 tentativas).',
    },
    {
      id: 'POST',
      moment: 3,
      name: 'Guardrail post',
      what: 'Política aplicada à receita gerada: um ingrediente com alérgeno declarado bloqueia o resultado, sem conteúdo parcial.',
    },
  ];
  const MOMENTS = [
    {
      n: 1,
      title: 'Montar o pack',
      when: 'ao iniciar o app',
      btn: 'Montar pack',
      path: '/api/pack',
      stages: ['SRC', 'PACK'],
    },
    {
      n: 2,
      title: 'Indexar',
      when: 'fora da consulta (pnpm db:reindex)',
      btn: 'Indexar',
      path: '/api/index',
      stages: ['EMB', 'VEC'],
    },
    {
      n: 3,
      title: 'Consultar',
      when: 'a cada pedido',
      btn: 'Consultar',
      path: '/api/query',
      stages: ['PRE', 'RET', 'GEN', 'VAL', 'POST'],
    },
  ];

  const state = { events: [], selected: null, busy: false, status: null, result: null, seq: 0 };

  function json(value) {
    return esc(JSON.stringify(value, null, 2));
  }

  async function call(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    const data = await res
      .json()
      .catch(() => ({ error: `Resposta inválida (HTTP ${res.status})` }));
    if (!res.ok || data.error) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function counters(stage) {
    const list = state.events.filter((e) => e.stage === stage);
    return {
      inn: list.filter((e) => e.dir === 'in').length,
      out: list.filter((e) => e.dir === 'out').length,
      info: list.filter((e) => e.dir === 'info').length,
    };
  }

  function renderStatus() {
    const s = state.status;
    const el = $('#real-status');
    if (!s) return;
    if (!s.available) {
      el.className = 'callout warn';
      el.innerHTML = `<strong>Kit real indisponível.</strong> ${esc(s.reason || '')} Rode <code>pnpm playground</code> (carrega o <code>.env</code> e o <code>tsx</code>) e abra <code>http://localhost:5173</code>.`;
      document.querySelectorAll('#tab-real button[data-act]').forEach((b) => (b.disabled = true));
      return;
    }
    const miss = [
      !s.gemini && 'Gemini (GEMINI_*)',
      !s.database && 'banco (PGVECTOR_URL ou DATABASE_URL)',
    ].filter(Boolean);
    el.className = miss.length ? 'callout warn' : 'callout';
    el.innerHTML = miss.length
      ? `<strong>Faltam variáveis no .env:</strong> ${esc(miss.join(', '))}. Só os NOMES são mostrados, nunca os valores.`
      : `<strong>Kit real ligado.</strong> Geração: <code>${esc(s.geminiModel)}</code> · embeddings: <code>${esc(s.embedModel)}</code> · fonte do pack: <code>${esc(s.packSource)}</code> · TACO: ${s.taco ? 'sim' : 'não'}. As chamadas ao Gemini e ao Postgres são <strong>reais</strong> (consomem cota).`;
  }

  function renderFlow() {
    $('#real-flow').innerHTML = MOMENTS.map((m) => {
      const nodes = m.stages
        .map((id) => {
          const st = STAGES.find((x) => x.id === id);
          const c = counters(id);
          const idle = c.inn + c.out + c.info === 0;
          return `<button type="button" class="rnode${state.selected === id ? ' sel' : ''}${idle ? ' idle' : ''}" data-stage="${id}" title="${esc(st.what)}">
            <strong>${esc(st.name)}</strong>
            <span class="rcount">${idle ? 'sem eventos ainda' : `↓ ${c.inn} entrou · ↑ ${c.out} saiu${c.info ? ` · ${c.info} reg.` : ''}`}</span>
          </button>`;
        })
        .join('<span class="rarrow" aria-hidden="true">→</span>');
      const extra =
        m.n === 1
          ? `<label class="rsel">Fonte <select id="real-source"><option value="">padrão do .env (${esc((state.status && state.status.packSource) || 'file')})</option><option value="file">file (data.ts)</option><option value="db">db (Postgres)</option></select></label>`
          : '';
      return `<section class="rmoment">
        <header><span class="rn">${m.n}</span><div><h3>${esc(m.title)}</h3><p class="muted small">${esc(m.when)}</p></div>
        ${m.n < 3 ? `<button class="btn" type="button" data-act="${m.n}" ${state.busy ? 'disabled' : ''}>${esc(m.btn)}</button>` : ''}</header>
        ${extra}
        <div class="rnodes">${nodes}</div>
      </section>`;
    }).join('');
  }

  function eventHtml(e) {
    const badge = { in: '↓ entrou', out: '↑ saiu', info: 'registro' }[e.dir];
    return `<details class="revent ${e.dir}">
      <summary><span class="rbadge ${e.dir}">${badge}</span> <code>${esc(e.stage)}</code> ${esc(e.title)} <span class="muted small">+${e.t} ms · momento ${e.moment}</span></summary>
      <pre class="rpre">${json(e.data)}</pre>
    </details>`;
  }

  function renderDetail() {
    const el = $('#real-detail');
    const id = state.selected;
    const st = STAGES.find((x) => x.id === id);
    const list = state.events.filter((e) => !id || e.stage === id);
    const head = st
      ? `<h3>${esc(st.name)} <span class="muted small">(momento ${st.moment})</span></h3><p>${esc(st.what)}</p><p><button class="btn ghost" type="button" data-all>Ver todas as etapas</button></p>`
      : `<h3>Linha do tempo de tudo</h3><p class="muted">Clique numa etapa acima para ver só o que entrou e saiu dela.</p>`;
    el.innerHTML =
      head +
      (list.length
        ? list.map(eventHtml).join('')
        : '<p class="muted">Nada rodou ainda. Use os botões dos momentos 1 e 2 e o formulário do momento 3.</p>');
  }

  function renderResult() {
    const r = state.result;
    const el = $('#real-result');
    if (!r) {
      el.innerHTML = '';
      return;
    }
    const tone = { ok: 'ok', blocked: 'warn', invalid: 'bad' }[r.status];
    let body;
    if (r.status === 'ok') {
      body = `<strong>${esc(r.data.title)}</strong> — ${esc(r.data.calories)} kcal<ul>${r.data.ingredients.map((i) => `<li>${esc(i.name)}: ${esc(i.grams)} g</li>`).join('')}</ul><ol>${r.data.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol><p class="muted small">tokens: ${esc(r.usage.inputTokens)} entrada · ${esc(r.usage.outputTokens)} saída</p>`;
    } else if (r.status === 'blocked') {
      body = `Bloqueado por <code>${esc(r.guardrailId)}</code>: ${esc(r.reason)}`;
    } else {
      body = `Inválido após ${esc(r.attempts)} tentativa(s):<ul>${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
    }
    el.innerHTML = `<div class="callout ${tone === 'ok' ? '' : tone}"><span class="mock-badge">${esc(r.status.toUpperCase())}</span> ${body}</div>`;
  }

  function renderAll() {
    renderStatus();
    renderFlow();
    renderDetail();
    renderResult();
  }

  function setBusy(busy, msg) {
    state.busy = busy;
    $('#real-msg').textContent = msg || '';
    document
      .querySelectorAll('#tab-real button[data-act], #real-run')
      .forEach((b) => (b.disabled = busy || !(state.status && state.status.available)));
  }

  async function runMoment(n, path, body) {
    setBusy(true, `Momento ${n} em andamento…`);
    if (n === 3) {
      // Cada consulta começa limpa: some o que a anterior deixou (eventos do momento 3 e o resultado).
      // Os eventos dos momentos 1 e 2 (montagem e indexação) continuam, porque a consulta depende deles.
      state.events = state.events.filter((e) => e.moment !== 3);
      state.result = null;
      renderAll();
    }
    try {
      const data = await call(path, body);
      data.events.forEach((e) => state.events.push({ ...e, moment: n, seq: state.seq++ }));
      if (n === 1) state.status.mounted = true;
      if (data.result) state.result = data.result;
      $('#real-msg').textContent = n === 2 ? `Indexadas ${data.indexed} receita(s).` : 'Concluído.';
    } catch (error) {
      $('#real-msg').textContent = `Erro: ${error.message}`;
      state.events.push({
        t: 0,
        stage: 'PIPE',
        dir: 'info',
        title: 'erro',
        data: { message: error.message },
        moment: n,
        seq: state.seq++,
      });
    }
    state.busy = false;
    renderAll();
    setBusy(false, $('#real-msg').textContent);
  }

  function init() {
    fetch('/api/status')
      .then((r) => r.json())
      .catch(() => ({
        available: false,
        reason: 'Sem servidor com API (a página foi aberta direto do arquivo?).',
      }))
      .then((s) => {
        state.status = s;
        renderAll();
        setBusy(false, '');
      });
    renderAll();

    $('#tab-real').addEventListener('click', (ev) => {
      const node = ev.target.closest('[data-stage]');
      if (node) {
        state.selected = state.selected === node.dataset.stage ? null : node.dataset.stage;
        renderFlow();
        renderDetail();
        return;
      }
      if (ev.target.closest('[data-all]')) {
        state.selected = null;
        renderFlow();
        renderDetail();
        return;
      }
      const act = ev.target.closest('[data-act]');
      if (act) {
        const n = Number(act.dataset.act);
        if (n === 1) {
          const source = $('#real-source') && $('#real-source').value;
          runMoment(1, '/api/pack', source ? { source } : {});
        } else runMoment(2, '/api/index', {});
      }
      if (ev.target.closest('#real-clear')) {
        state.events = [];
        state.result = null;
        state.selected = null;
        renderAll();
      }
      const preset = ev.target.closest('[data-preset]');
      if (preset) {
        const [request, allergens] = preset.dataset.preset.split('|');
        $('#real-request').value = request;
        $('#real-allergens').value = allergens;
      }
      if (ev.target.closest('#real-run')) {
        runMoment(3, '/api/query', {
          request: $('#real-request').value,
          rag: $('#real-rag').checked,
          allergens: $('#real-allergens')
            .value.split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        });
      }
    });
  }

  window.RealTab = { init };
})();
