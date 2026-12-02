// Income Engine -- ticker.js
// currentBBSpan declared as global in index.html
function _tkTimeout(p,ms,label){return Promise.race([p,new Promise((_,rej)=>setTimeout(()=>rej(new Error('Timeout: '+label)),ms))]);}
// hist2y_-style timestamp -> 'YYYY-MM-DD'. Goes through the shared
// _parseHist2yDate() (defined in wheelbacktest.js, loaded earlier) so the
// epoch-seconds-vs-milliseconds handling stays in one place instead of
// being reimplemented per call site -- previously three separate local
// closures here had three slightly different (one incomplete) versions
// of this same check.
function _tkDateStr(d){const parsed=_parseHist2yDate(d);return parsed?parsed.toISOString().split('T')[0]:null;}

// Yahoo's dividendYield/trailingAnnualDividendYield fields are
// inconsistently formatted across different tickers -- most return a
// decimal fraction (0.025 = 2.5%), but some (observed: VXUS) return an
// already-computed percentage (2.51 meaning 2.51%), which an unconditional
// *100 conversion then doubles into a nonsensical number (251.00%). No
// real security's raw decimal yield is ever remotely close to 100%, so a
// raw value above 1 is treated as already being a percentage rather than
// multiplied further. A second, looser safety net (30%) catches whatever
// this doesn't anticipate -- an implausible result is shown as
// unavailable rather than a wrong-looking number, since this feeds real
// income-strategy decisions, not just a cosmetic display.
function _normalizeDividendYield(raw){
  if(raw==null)return null;
  const pct=raw>1?raw:raw*100;
  return pct<=30?pct:null;
}
// Ticker tab: load, render, restore from cache, chart functions.
// Globals used: currentTicker, WORKER_URL, S, offlineMode
// Dependencies: helpers.js, api.js, storage.js

async function loadTicker(){
  const t=document.getElementById('ticker-select').value;if(!t)return;
  if(t!==currentTicker){currentTicker=t;S.set('last_ticker',t);document.getElementById('options-ticker-select').value=t;clearOptionsState();currentBBSpan='6m';currentRPSpan='2y';_renderContextBar();}
  // Cache-freshness gate (rule shared via _isPriceCacheFresh in ui.js):
  //  - Market hours through 1hr after close (9:30am-5:00pm ET): 5-minute TTL.
  //  - Outside that window (evenings, weekends): the cache is fresh only if the
  //    snapshot was taken at least an hour after the LAST COMPLETED CLOSE (so it
  //    holds the official close print). A snapshot from mid-week or earlier is
  //    refetched once, then stays fresh until the next close. This replaced
  //    "outside the window, any age is fresh", which kept serving old data.
  //  - Offline: serve whatever cache exists immediately instead of sitting
  //    through fetch timeouts.
  //  Force Refresh / Prefetch All / the ticker refresh button always pull fresh data.
  const _cachedSnap=S.get('snap_'+t);
  if(_cachedSnap&&navigator.onLine===false){
    restoreTickerFromCache(t);
    showOfflineBanner(_cachedSnap.ts,_cachedSnap.tsEpoch);
    return;
  }
  if(_cachedSnap?.tsEpoch&&_isPriceCacheFresh(_cachedSnap.tsEpoch)){
    restoreTickerFromCache(t);
    return;
  }
  document.getElementById('ticker-content').innerHTML=`<div class="card"><div style="display:flex;align-items:center;gap:8px;font-family:var(--mono);font-size:12px;color:var(--text2)"><div class="spinner"></div>Loading ${t}...</div></div>`;
  try{
    let snap,hist6mo,hist1y,news,recData,isLive=true;
    const _fetchUpgrades=S.get('fetch_upgrades_enabled')==='true';
    // Finnhub retained only for earnings calendar (BMO/AMC timing most reliable here)
    // and news/recommendations. Historical earnings (actual vs estimate) now comes
    // from Yahoo's earningsHistory module via quoteSummary, and upgrades/downgrades
    // is only fetched when explicitly enabled in Settings (default off).
    let earnings,upgrades,ah,qs,h2,idRes;
    const _finnhubSeq=(async()=>{
      // Some security types (e.g. mutual funds) trigger a 403 from Finnhub's
      // earnings-calendar endpoint rather than an empty result -- caught
      // here so it degrades to "no earnings data" (which is simply true for
      // a mutual fund) instead of aborting this whole Promise.all and
      // discarding the Yahoo quote/history data that succeeded fine on its
      // own. prefetch.js already guards this identical call the same way.
      const _e=await _tkTimeout(fh(`/calendar/earnings?symbol=${t}&from=${fmtDate(addDays(new Date(),-740))}&to=${fmtDate(addDays(new Date(),180))}`),10000,'earnings').catch(e=>{console.warn('earnings calendar failed:',t,e?.message);return null;});
      const _u=_fetchUpgrades?await _tkTimeout(fh(`/stock/upgrade-downgrade?symbol=${t}&from=${fmtDate(addDays(new Date(),-90))}`),8000,'upgrades').catch(()=>null):null;
      return[_e,_u];
    })();
    const _yahooBatch=Promise.all([
      fetchAfterHoursPrice(t),
      fetchQuoteSummary(t),
      _tkTimeout(yahooHistory(t,'2y','1d'),15000,'hist2y').catch(()=>null),
      // 5-minute bars for the Ticker card's sparkline: fetched alongside the price so a refreshed
      // price never sits next to an old chart. Same call as refreshSingleTicker / Prefetch All.
      _tkTimeout(yahooHistory(t,'1d','5m'),10000,'intraday').catch(()=>null)
    ]);
    try{
      [[earnings,upgrades],[ah,qs,h2,idRes]]=await Promise.all([_finnhubSeq,_yahooBatch]);
      // Build snap from Yahoo /quote (via fetchAfterHoursPrice which now returns full quote fields).
      // Some security types -- notably mutual funds, which price once daily
      // via NAV rather than a continuously-updating "regular market price"
      // -- don't populate regularMarketPrice via the live /quote endpoint
      // even though the quote request itself succeeds. Fall back to the
      // latest close from the concurrently-fetched 2Y history in that case
      // (h2 -- already fetched, no extra network cost required) -- for a
      // once-daily-priced security that's the more correct number anyway,
      // not just a workaround for a missing field. ah is normalized to {}
      // rather than left null so every ah.xxx access below stays safe.
      if(!ah)ah={};
      let _price=ah.price,_prev=ah.prevClose;
      if(_price==null&&h2?.closes?.length){
        const _validCloses=h2.closes.filter(c=>c!=null&&c>0);
        if(_validCloses.length){
          _price=_validCloses[_validCloses.length-1];
          _prev=_validCloses.length>=2?_validCloses[_validCloses.length-2]:_price;
        }
      }
      if(_price==null)throw new Error('No data available for '+t);
      _prev=_prev||_price;
      const _prevSnap=S.get('snap_'+t);
      const _pmFields=_resolvePostMarketFields(ah,_prevSnap);
      const _earnRes=_resolveUpcomingEarnings(t,earnings?.earningsCalendar); // provider date, or the user's correction
      snap={
        ticker:t,
        // Falls back to the previously cached name first, ticker symbol
        // only as a last resort -- a one-off fetch with a missing
        // longName/shortName (rare, but observed for NVDA specifically)
        // should not permanently overwrite a perfectly good cached name
        // with the bare ticker until some future fetch happens to
        // include a name again.
        name:ah.name||_prevSnap?.name||t,
        price:_price,
        prevClose:_prev,
        change:_price-_prev,
        changePct:((_price-_prev)/_prev*100),
        high:ah.high||null,
        low:ah.low||null,
        marketCap:ah.marketCap||null,
        peRatio:ah.peRatio||null,
        peForward:ah.forwardPE||null,
        epsTTM:ah.trailingEps||null,
        dividendYield:_normalizeDividendYield(ah.dividendYield), // handles Yahoo's inconsistent decimal-vs-percentage units
        marketState:_pmFields.marketState,
        intradayVolume:ah.intradayVolume||null,
        postMarketPrice:_pmFields.postMarketPrice,
        postMarketChange:_pmFields.postMarketChange,
        postMarketChangePct:_pmFields.postMarketChangePct,
        postMarketAsOf:_pmFields.postMarketAsOf,
        // Upcoming earnings: the Finnhub calendar's next date (BMO/AMC timing), unless the
        // user has corrected it -- see _resolveUpcomingEarnings in helpers.js
        ..._earningsSnapFields(_earnRes),
        // quoteSummary-derived fields (sector/beta/PEG/price targets/etc.) are
        // seeded from the previous cached snap here, NOT left unset -- this
        // object literal gets saved below (and possibly again after the qs
        // merge further down) regardless of whether quoteSummary succeeds
        // this run. Without this seed, a quoteSummary fetch failure (or the
        // brief in-between window before it resolves) would silently wipe
        // every one of these fields to undefined on save, discarding
        // perfectly good previously-cached data. quoteSummary fails as one
        // atomic unit (fully populated or fully null, never partial), so
        // these are preserved or refreshed together, not field-by-field.
        sector:_prevSnap?.sector??null,industry:_prevSnap?.industry??null,
        beta:_prevSnap?.beta??null,pegRatio:_prevSnap?.pegRatio??null,
        evToEbitda:_prevSnap?.evToEbitda??null,totalAssets:_prevSnap?.totalAssets??null,
        shortPctFloat:_prevSnap?.shortPctFloat??null,shortRatioYahoo:_prevSnap?.shortRatioYahoo??null,
        ptMean:_prevSnap?.ptMean??null,ptHigh:_prevSnap?.ptHigh??null,ptLow:_prevSnap?.ptLow??null,ptAnalysts:_prevSnap?.ptAnalysts??null,
        earningsTrend:_prevSnap?.earningsTrend??null,recTrend:_prevSnap?.recTrend??null,earningsHistoryYahoo:_prevSnap?.earningsHistoryYahoo??null,
        revenueGrowthYahoo:_prevSnap?.revenueGrowthYahoo??null,operatingMarginsYahoo:_prevSnap?.operatingMarginsYahoo??null,fcfMarginYahoo:_prevSnap?.fcfMarginYahoo??null,
        // true = these fields (if present at all) are carried over from a
        // previous fetch, not confirmed fresh this run. Set false only
        // inside the qs-success branch below. Read directly off the saved
        // snap by the Refresh Health tracking and the Valuation dashboard
        // view -- one flag, one source of truth, no separate tracking.
        summaryDegraded:true,summaryTs:_prevSnap?.summaryTs??null,summaryTsEpoch:_prevSnap?.summaryTsEpoch??null,
        ts:nowPT(),tsEpoch:Date.now(),isLive:true
      };
      S.set('snap_'+t,snap);
      // Only touch the upgrades cache when the toggle is on AND the fetch genuinely
      // resolved (upgrades!==null) -- a disabled toggle or a failed fetch both leave
      // whatever was previously cached untouched, rather than overwriting it with an
      // empty array and a fresh timestamp (which previously masked real failures).
      if(_fetchUpgrades&&upgrades!==null){
        S.set('upgrades_'+t,{data:upgrades&&upgrades.length?upgrades.slice(0,6):[],ts:nowPT(),tsEpoch:Date.now()});
      }

      // Enrich with Yahoo quoteSummary (beta, short interest, R40 inputs, price targets, trends)
      // -- qs was already fetched concurrently above, alongside the quote and hist2y calls
      try{
        if(qs){
          snap.summaryDegraded=false;snap.summaryTs=nowPT();snap.summaryTsEpoch=Date.now();
          if(qs.sector!=null)snap.sector=qs.sector;
          if(qs.industry!=null)snap.industry=qs.industry;
          if(qs.beta!=null)snap.beta=qs.beta;
          if(qs.ptMean){snap.ptMean=qs.ptMean;snap.ptHigh=qs.ptHigh||null;snap.ptLow=qs.ptLow||null;snap.ptAnalysts=qs.ptAnalysts||null;}
          if(qs.pegRatio!=null)snap.pegRatio=qs.pegRatio;
          if(qs.evToEbitda!=null)snap.evToEbitda=qs.evToEbitda;
          if(qs.shortPctFloat!=null){snap.shortPctFloat=qs.shortPctFloat;snap.shortRatioYahoo=qs.shortRatioYahoo;}
          if(qs.totalAssets!=null)snap.totalAssets=qs.totalAssets;
          if(qs.earningsTrend&&qs.earningsTrend.length)snap.earningsTrend=qs.earningsTrend;
          if(qs.recTrend&&qs.recTrend.length)snap.recTrend=qs.recTrend;
          if(qs.earningsHistoryYahoo&&qs.earningsHistoryYahoo.length)snap.earningsHistoryYahoo=qs.earningsHistoryYahoo;
          if(qs.revenueGrowthYahoo!=null)snap.revenueGrowthYahoo=qs.revenueGrowthYahoo;
          if(qs.operatingMarginsYahoo!=null)snap.operatingMarginsYahoo=qs.operatingMarginsYahoo;
          if(qs.freeCashflowYahoo!=null&&qs.totalRevenueYahoo!=null&&qs.totalRevenueYahoo!==0)
            snap.fcfMarginYahoo=qs.freeCashflowYahoo/qs.totalRevenueYahoo;
          S.set('snap_'+t,snap);
          if(typeof _earningsObserveFreshSnapshot==='function')_earningsObserveFreshSnapshot(t,snap);if(qs?.earningsHistoryYahoo?.length&&typeof _earningsTelemetryCapture==='function')_earningsTelemetryCapture(t,qs.earningsHistoryYahoo,'Yahoo quoteSummary',snap);
        }
      }catch{}
      recData=snap.recTrend&&snap.recTrend.length?snap.recTrend[0]:null;
    }catch{
      const cached=S.get('snap_'+t);if(cached){snap=cached;isLive=false;showOfflineBanner(cached.ts,cached.tsEpoch);}else throw new Error('No data available');
      recData=snap.recTrend&&snap.recTrend.length?snap.recTrend[0]:null;
    }
    // Single 2Y fetch (already resolved above, concurrently with the quote/earnings calls)
    // populates all three history cache keys
    try{
      if(!h2)throw new Error('hist2y unavailable');
      const _ts2=h2.timestamps.map(d=>Math.floor(d.getTime()/1000));
      const _cl2=h2.closes.map(v=>v!=null?Math.round(v*100)/100:null);
      const _vl2=h2.volumes?h2.volumes.map(v=>v||0):null;
      const _ac2=h2.adjcloses?h2.adjcloses.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _op2=h2.opens?h2.opens.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _hi2=h2.highs?h2.highs.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _lo2=h2.lows?h2.lows.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _now=nowPT();
      S.set('hist2y_'+t,{timestamps:_ts2,closes:_cl2,volumes:_vl2,adjcloses:_ac2,opens:_op2,highs:_hi2,lows:_lo2,ts:_now,tsEpoch:Date.now()});
      // Build live hist objects for rendering (sliced from 2Y data -- no separate keys stored)
      hist6mo={timestamps:h2.timestamps.slice(-126),closes:h2.closes.slice(-126),volumes:h2.volumes?h2.volumes.slice(-126):[]};
      hist1y={timestamps:h2.timestamps.slice(-252),closes:h2.closes.slice(-252),volumes:h2.volumes?h2.volumes.slice(-252):[]};
    }catch{
      // Fallback to hist2y_ cache -- slice for the spans needed
      const ch2=S.get('hist2y_'+t);
      if(ch2){
        const _ts=ch2.timestamps.map(d=>new Date(typeof d==='number'?d*1000:d));
        const _cl=ch2.closes,_vl=ch2.volumes||[];
        hist6mo={timestamps:_ts.slice(-126),closes:_cl.slice(-126),volumes:_vl.slice(-126)};
        hist1y={timestamps:_ts.slice(-252),closes:_cl.slice(-252),volumes:_vl.slice(-252)};
        if(!isLive)showOfflineBanner(ch2.ts,ch2.tsEpoch);
      }
    }
    // Sparkline source. Independent of the hist2y result above; a failed or empty intraday
    // fetch writes nothing and leaves the previous cache (which the sparkline then age-checks).
    _storeIntradayCache(t,idRes);
    // ── Save pending earnings date + promote passed dates to confirmed ────────
    try{
      // Promote any pending dates that have now passed
      promoteEarningsPending(t);
      // Save current future earnings date to pending cache
      const _futRes=_resolveUpcomingEarnings(t,earnings?.earningsCalendar);
      if(_futRes.date)saveEarningsPending(t,_futRes.date,_futRes.hour||null);
      // Supplement confirmed from past calendar entries (opportunistic).
      // NOTE: earningsHistoryYahoo intentionally excluded -- its date field is
      // Yahoo's fiscal PERIOD-END date, not the announcement date, and mining
      // it here previously fed wrong "confirmed" dates into this cache.
      // See _supplementConfirmedEarnings in helpers.js (shared with
      // refreshSingleTicker and prefetch.js).
      _supplementConfirmedEarnings(t,earnings?.earningsCalendar);
    }catch{}

    // hist2y_ already populated by single 2Y fetch above
    // ^GSPC + ^SP500TR 2Y history for relative performance chart (shared across tickers)
    try{
      const cacheAge=(Date.now()-(S.get('hist2y_sp500')?.ts||0))/3600000;
      const cacheAgeTR=(Date.now()-(S.get('hist2y_sp500tr')?.ts||0))/3600000;
      const [_gspc,_sp500tr]=await Promise.all([
        cacheAge>4?_tkTimeout(yahooHistory('^GSPC','2y','1d'),15000,'GSPC').catch(()=>null):Promise.resolve(null),
        cacheAgeTR>4?_tkTimeout(yahooHistory('^SP500TR','2y','1d'),15000,'SP500TR').catch(()=>null):Promise.resolve(null)
      ]);
      if(_gspc)S.set('hist2y_sp500',{timestamps:_gspc.timestamps.map(d=>Math.floor(d.getTime()/1000)),closes:_gspc.closes.map(v=>v!=null?Math.round(v*100)/100:null),ts:Date.now()});
      if(_sp500tr)S.set('hist2y_sp500tr',{timestamps:_sp500tr.timestamps.map(d=>Math.floor(d.getTime()/1000)),closes:_sp500tr.closes.map(v=>v!=null?Math.round(v*100)/100:null),ts:Date.now()});
    }catch{}
    // Historical earnings dates for the chart markers -- see _buildEarningsHistory
    // in helpers.js for the full algorithm (shared with prefetch.js).
    _buildEarningsHistory(t);
    // Multiple History (TTM & forward P/E) -- must run after both hist2y_
    // and earnings_hist_ (just above) are current, since it needs both a
    // dense price map and confirmed BMO/AMC report timing.
    _updateMultipleHistory(t,S.get('snap_'+t),S.get('hist2y_'+t));
    _updateNextFYHistory(t,S.get('snap_'+t),S.get('hist2y_'+t));
    try{news=await _tkTimeout(fetchNews(t),10000,'news');S.set('news_'+t,{items:(news||[]).slice(0,10).map(n=>({headline:n.headline,summary:n.summary?n.summary.slice(0,200):null,url:n.url,source:n.source,datetime:n.datetime,sentiment:n.sentiment})),ts:nowPT(),tsEpoch:Date.now()});}
    catch{const cn=S.get('news_'+t);if(cn)news=cn.items;}
    const upgradesData=S.get('upgrades_'+t)?.data||[];
    // Re-read snap from localStorage to pick up fetchQuoteSummary enrichment
    // (ptMean, pegRatio, earningsTrend etc. are saved there by fetchQuoteSummary)
    const snapFinal=S.get('snap_'+t)||snap;
    const _h2=S.get('hist2y_'+t);
    const _useTR=getRPTotalReturn();
    const _hist2y=_buildTickerHist2y(_h2);
    const _spKey=_useTR?'hist2y_sp500tr':'hist2y_sp500';
    const _sp2=S.get(_spKey)||((_useTR)?S.get('hist2y_sp500'):null);
    const _hist2ySP=_sp2?{timestamps:_sp2.timestamps.map(d=>new Date(d*1000)),closes:_sp2.closes}:null;
    const _ehc=S.get('earnings_hist_'+t);const _earningsHistory=_ehc?.data||null;
    renderTickerContent(snapFinal,hist6mo,hist1y,news,recData,upgradesData,isLive,_hist2y,_hist2ySP,_earningsHistory);renderWatchlist();
  }catch(err){document.getElementById('ticker-content').innerHTML=`<div class="card"><div style="font-family:var(--mono);font-size:12px;color:var(--red)">Error: ${err.message}</div></div>`;}
}

function restoreTickerFromCache(t){
  if(!t)return;
  // Skip restore if a live render just happened for this ticker (within 5 seconds)
  if(_lastLiveRenderTicker===t&&Date.now()-_lastLiveRenderTime<5000)return;
  // Always read the latest snap -- may be enriched by fetchQuoteSummary since last render
  const snap=S.get('snap_'+t);if(!snap)return;
  const ch2=S.get('hist2y_'+t);
  // Derive 6M and 1Y slices from hist2y_ -- no separate hist_ or hist1y_ keys stored
  let hist6mo=null,hist1y=null;
  if(ch2){
    const _ts=ch2.timestamps.map(d=>new Date(typeof d==='number'&&d<1e10?d*1000:d));
    const _cl=ch2.closes,_vl=ch2.volumes||[];
    hist6mo={timestamps:_ts.slice(-126),closes:_cl.slice(-126),volumes:_vl.slice(-126)};
    hist1y={timestamps:_ts.slice(-252),closes:_cl.slice(-252),volumes:_vl.slice(-252)};
  }
  const _rUseTR=getRPTotalReturn();
  const hist2y=_buildTickerHist2y(ch2);
  const _rSpKey=_rUseTR?'hist2y_sp500tr':'hist2y_sp500';
  const sp2c=S.get(_rSpKey)||((_rUseTR)?S.get('hist2y_sp500'):null);
  const hist2ySP=sp2c?{timestamps:sp2c.timestamps.map(d=>new Date(d*1000)),closes:sp2c.closes}:null;
  const ehc=S.get('earnings_hist_'+t);const earningsHistory=ehc?.data||null;
  const cn=S.get('news_'+t);
  const cu=S.get('upgrades_'+t);
  const _cRecData=snap.recTrend&&snap.recTrend.length?snap.recTrend[0]:null;
  renderTickerContent(snap,hist6mo,hist1y,cn?cn.items:null,_cRecData,cu?cu.data:[],false,hist2y,hist2ySP,earningsHistory);
  setTimeout(refreshTsChipAges,50);
}

function buildPriceTargetCard(snap){
  const pct=((snap.ptMean-snap.price)/snap.price*100);
  const col=snap.ptMean>snap.price?'var(--green)':'var(--red)';
  const spread=snap.ptLow&&snap.ptHigh?(snap.ptHigh-snap.ptLow).toFixed(2):null;
  const spreadPct=snap.ptLow&&snap.ptHigh?((snap.ptHigh-snap.ptLow)/snap.ptMean*100).toFixed(0):null;
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--accent3)"></span>Analyst Price Target</div>'
    +'<div class="metrics-grid">'
    +'<div class="metric-tile"><div class="metric-label">Consensus Target</div>'
    +'<div class="metric-value" style="color:'+col+'">$'+snap.ptMean.toFixed(2)+'</div>'
    +'<div class="metric-sub">'+(pct>=0?'+':'')+pct.toFixed(1)+'% from current'+(snap.ptAnalysts?' &middot; '+snap.ptAnalysts+' analysts':'')+'</div></div>'
    +(snap.ptLow?'<div class="metric-tile"><div class="metric-label">Low Target</div><div class="metric-value">$'+snap.ptLow.toFixed(2)+'</div><div class="metric-sub">'+(((snap.ptLow-snap.price)/snap.price*100)).toFixed(1)+'% from current</div></div>':'')
    +(snap.ptHigh?'<div class="metric-tile"><div class="metric-label">High Target</div><div class="metric-value">$'+snap.ptHigh.toFixed(2)+'</div><div class="metric-sub">'+(((snap.ptHigh-snap.price)/snap.price*100)).toFixed(1)+'% from current</div></div>':'')
    +(spread?'<div class="metric-tile"><div class="metric-label">Analyst Range</div><div class="metric-value" style="font-size:14px">$'+spread+'</div><div class="metric-sub">'+spreadPct+'% spread -- '+( parseFloat(spreadPct)<30?'High consensus':'Wide disagreement')+'</div></div>':'')
    +'</div></div>';
}

function buildEarningsTrendCard(trend){
  const periodLabel=p=>{
    if(p==='0q')return'This Qtr';if(p==='+1q')return'Next Qtr';
    if(p==='0y')return'This Year';if(p==='+1y')return'Next Year';return p;
  };
  // Filters out any null/malformed entry first -- a bad entry in this
  // array (unlikely, but this is unvalidated third-party API data) would
  // otherwise throw on p.epsMean and take down the whole card instead of
  // just skipping that one row.
  const rows=trend.filter(p=>p).map(p=>{
    const epsStr=p.epsMean!=null?'$'+p.epsMean.toFixed(2):'--';
    const revStr=p.revenueAvg!=null?(p.revenueAvg>=1e9?(p.revenueAvg/1e9).toFixed(1)+'B':(p.revenueAvg/1e6).toFixed(0)+'M'):'--';
    const growthStr=p.growth!=null?((p.growth>=0?'+':'')+( p.growth*100).toFixed(1)+'%'):'--';
    const growthCol=p.growth!=null?(p.growth>0?'var(--green)':'var(--red)'):'var(--text3)';
    return '<tr>'
      +'<td style="color:var(--text2)">'+periodLabel(p.period)+'</td>'
      +'<td>'+epsStr+'</td>'
      +'<td>'+revStr+'</td>'
      +'<td style="color:'+growthCol+'">'+growthStr+'</td>'
      +'</tr>';
  }).join('');
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--warn)"></span>Earnings Estimates</div>'
    +'<div class="options-table-wrap"><table class="options-table">'
    +'<thead><tr><th style="text-align:left">Period</th><th style="text-align:left">EPS Est</th><th style="text-align:left">Revenue</th><th style="text-align:left">Growth</th></tr></thead>'
    +'<tbody>'+rows+'</tbody></table></div></div>';
}

function buildRecTrendCard(trend){
  // Same null-entry guard as buildEarningsTrendCard above, applied before
  // slicing to the first 3 months so a bad entry can't throw partway
  // through rendering.
  const months=trend.filter(m=>m).slice(0,3);
  const cols=['#00d4aa','#4fc3f7','#555870'];
  const rows=months.map((m,i)=>{
    const total=(m.strongBuy||0)+(m.buy||0)+(m.hold||0)+(m.sell||0)+(m.strongSell||0);
    const buyPct=total?Math.round(((m.strongBuy||0)+(m.buy||0))/total*100):0;
    const holdPct=total?Math.round((m.hold||0)/total*100):0;
    const sellPct=total?Math.round(((m.sell||0)+(m.strongSell||0))/total*100):0;
    return '<tr>'
      +'<td style="color:var(--text3);font-size:10px">'+m.period+'</td>'
      +'<td style="color:var(--green)">'+buyPct+'% buy</td>'
      +'<td style="color:var(--text2)">'+holdPct+'% hold</td>'
      +'<td style="color:var(--red)">'+sellPct+'% sell</td>'
      +'<td style="color:var(--text3)">'+total+'</td>'
      +'</tr>';
  }).join('');
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--accent2)"></span>Recommendation Trend (Monthly)</div>'
    +'<div class="options-table-wrap"><table class="options-table">'
    +'<thead><tr><th style="text-align:left">Month</th><th>Buy%</th><th>Hold%</th><th>Sell%</th><th>Total</th></tr></thead>'
    +'<tbody>'+rows+'</tbody></table></div></div>';
}

// ── Multiple History (TTM & forward P/E over time) ──────────────────────────
// Two storage keys per ticker:
//  multiple_hist_<ticker>: sparse, permanent, immutable once written. One
//    record per quarter, written the moment that quarter's actual EPS shows
//    up in earningsHistoryYahoo. Never edited after write, even across
//    usage gaps -- a staler lastSeen is an accepted, honestly-labeled
//    degradation, not something patched retroactively.
//  fwdpe_track_<ticker>: dense, temporary. Up to 2 in-flight groups (this
//    quarter / next quarter per earningsTrend's 0q/+1q), keyed by each
//    quarter's endDate (not by the 0q/+1q label, which shifts meaning as
//    the calendar rolls forward) with +/-45 day tolerance to absorb small
//    drift in Yahoo's own estimated quarter-end date. A new entry is
//    appended only when the quarterly EPS estimate actually changes, not
//    on every refresh -- this is a "spike then whittle" design: only the
//    nearest unrealized quarter/s ever carry dense data, and each group is
//    discarded the moment its quarter consolidates into a permanent record.
//
// Both TTM and forward multiples are stored on the same basis (a projected
// trailing-twelve-month EPS: 3 known trailing actuals + the 4th quarter's
// estimate or actual) specifically so the forward line and the realized
// line are comparable on one chart, not two different definitions of "P/E."

const _MH_TOLERANCE_DAYS=45;
function _mhDateDiffDays(a,b){return Math.abs((new Date(a)-new Date(b))/86400000);}
// How far past a fiscal quarter-end a report is allowed to land and still
// be treated as THAT quarter's report. Real reports typically land 20-45
// days after quarter-end; 120 days is generous headroom for a genuinely
// late reporter, while still catching the actual failure mode: if the
// correct quarter's earnings date is simply missing from tracked history
// (a data gap), an UNBOUNDED "earliest date at or after quarter-end"
// search would happily grab the FOLLOWING quarter's report -- months
// later -- and silently attach it as if it were this quarter's, producing
// a valid-looking but wrong report date, report price, and TTM multiple.
const _MH_MAX_REPORT_LAG_DAYS=120;

// {dateStr: close} map from a hist2y_-shaped object (timestamps as Date
// objects or epoch seconds, per _parseHist2yDate's existing handling).
function _mhPriceMap(h2){
  const map={};if(!h2?.timestamps?.length)return map;
  h2.timestamps.forEach((ts,i)=>{
    const ds=_tkDateStr(ts);if(!ds)return;
    const c=h2.closes[i];if(c!=null)map[ds]=c;
  });
  return map;
}
function _mhPriorTradingDayPrice(priceMap,dateStr){
  let best=null;
  for(const d of Object.keys(priceMap).sort()){if(d<dateStr)best=d;else break;}
  return best?priceMap[best]:null;
}
// Nearest confirmed/manual earnings date at or after a quarter's end date --
// reuses the same earnings_hist_ cache (and its overrides) as the rest of
// the app rather than a second date source.
function _mhFindReportInfo(ticker,quarterEndDate){
  const candidates=_getEarningsWithOverrides(ticker).map(_effectiveEarningsDate)
    .filter(e=>e.date>=quarterEndDate&&_mhDateDiffDays(e.date,quarterEndDate)<=_MH_MAX_REPORT_LAG_DAYS)
    .sort((a,b)=>a.date.localeCompare(b.date));
  return candidates.length?candidates[0]:null;
}
// AMC: report lands after this close, so it's still the last clean price.
// BMO, or hour unknown (defaults to the more conservative BMO convention):
// the report lands before this day opens, so the PRIOR close is last clean.
// withCandidates=true also returns BOTH raw candidates the choice was made
// between (not just the winner) -- cheap to keep permanently, and it means
// a future BMO/AMC convention bug can be re-derived from what's already
// stored, without needing hist2y_ to still cover that date years later.
function _mhPriceAtReport(priceMap,reportInfo,withCandidates){
  if(!reportInfo?.date)return withCandidates?{price:null,sameDayClose:null,priorDayClose:null}:null;
  const sameDayClose=priceMap[reportInfo.date]??null;
  const priorDayClose=_mhPriorTradingDayPrice(priceMap,reportInfo.date);
  const price=reportInfo.hour==='amc'?(sameDayClose??priorDayClose):priorDayClose;
  return withCandidates?{price,sameDayClose,priorDayClose}:price;
}
// Realized TTM EPS as of a given quarter: sum of the 4 most recent actuals
// with quarter-end date <= throughDate. Null (not partial) below 4 actuals.
// withComponents=true also returns the 4 individual {date,epsActual,
// epsEstimate} quarters behind the sum -- Yahoo's earningsHistoryYahoo is
// only ever a rolling ~4-quarter window, never an archive, so once a
// quarter ages out of it there's no way to recover the ingredients behind
// an old total unless we kept them ourselves at the time.
function _mhTtmEpsFromHistory(earningsHistoryYahoo,throughDate,withComponents){
  const actuals=(earningsHistoryYahoo||[])
    .filter(h=>h.epsActual!=null&&h.date&&(!throughDate||h.date<=throughDate))
    .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,4);
  if(actuals.length<4)return withComponents?{eps:null,components:null}:null;
  const eps=actuals.reduce((s,h)=>s+h.epsActual,0);
  if(!withComponents)return eps;
  const components=actuals.slice().sort((a,b)=>a.date.localeCompare(b.date))
    .map(h=>({date:h.date,epsActual:h.epsActual,epsEstimate:h.epsEstimate??null}));
  return{eps,components};
}
// Projected TTM EPS for a not-yet-reported quarter: its own current
// estimate + the 3 actual quarters immediately preceding it. Null (not
// partial) below 3 trailing actuals -- same honest-gap principle as above.
function _mhProjectedTtmEps(earningsHistoryYahoo,quarterEndDate,estimateEps){
  if(estimateEps==null)return null;
  const priorActuals=(earningsHistoryYahoo||[])
    .filter(h=>h.epsActual!=null&&h.date&&h.date<quarterEndDate)
    .sort((a,b)=>b.date.localeCompare(a.date)).slice(0,3);
  return priorActuals.length<3?null:estimateEps+priorActuals.reduce((s,h)=>s+h.epsActual,0);
}
// Yahoo's own annual estimates (0y/+1y) plus its native forward P/E,
// snapshotted alongside our own TTM-basis figures -- not used by any
// current chart computation, but cheap to keep, and it's exactly the kind
// of thing worth having on hand if a "why don't these two numbers match"
// question like the one worked through this session ever comes up again
// for a past quarter instead of today's.
function _mhYahooAnnualSnapshot(trendArr,peForward){
  const p0y=(trendArr||[]).find(p=>p?.period==='0y');
  const p1y=(trendArr||[]).find(p=>p?.period==='+1y');
  return{epsMean0y:p0y?.epsMean??null,epsMean1y:p1y?.epsMean??null,peForward:peForward??null};
}

// Called once per fresh fetch (loadTicker, refreshSingleTicker, prefetch.js),
// after snap, hist2y_, and earnings_hist_ are all current for this ticker.
// Idempotent: safe to call even when nothing changed, since dense entries
// are only appended on a genuine value change.
function _updateMultipleHistory(ticker,snap,hist2yCache){
  try{
    const trendArr=snap?.earningsTrend,histArr=snap?.earningsHistoryYahoo;
    if(!trendArr?.length)return; // no forward estimates to track (e.g. ETFs/funds)
    const priceMap=_mhPriceMap(hist2yCache);
    // Anchor to the most recent date that actually has a price bar, not
    // literal calendar-today -- on a weekend or market holiday, "today"
    // has no corresponding entry anywhere in hist2y_'s trading-day dates,
    // which means the chart's x-axis (built from those same dates) has no
    // slot to plot it at. A value can be perfectly correct and still be
    // unplottable if it's anchored to a date the chart can't place. Falls
    // back to literal today only if priceMap is empty entirely (e.g. very
    // first run before hist2y_ exists yet).
    const latestPriceDate=Object.keys(priceMap).sort().pop()||null;
    const today=latestPriceDate||_tkDateStr(Math.floor(Date.now()/1000));
    const trackKey='fwdpe_track_'+ticker,permKey='multiple_hist_'+ticker;
    let track=S.get(trackKey)||[];
    let perm=S.get(permKey)||[];

    // Step 0: reconcile any already-consolidated record whose report date
    // was corrected -- or un-corrected -- via a manual override AFTER the
    // fact. A deliberate, narrow exception to "permanent records are
    // immutable" -- immutability exists to prevent silent algorithmic
    // drift, not to resist a person explicitly asserting the original
    // guess was wrong (in either direction: adding a correction, or later
    // deciding it wasn't needed and clearing it back to the default).
    // Reconciles when EITHER the record currently sits on a live override
    // (isOverride) OR it was previously corrected by one that's since been
    // removed (reportDateWasOverride, stamped at the time -- otherwise a
    // cleared override would leave the record stuck on the old correction
    // forever, unable to revert). Never triggered by the algorithm simply
    // changing its own guess on its own, which should never retroactively
    // touch a permanent record -- and gated by the same price catch-up
    // check as Step 1, so a correction to a very recent date doesn't bake
    // in a stale price either.
    perm.forEach(r=>{
      const freshInfo=_mhFindReportInfo(ticker,r.quarterEndDate);
      if(!freshInfo?.date)return;
      if(!freshInfo.isOverride&&!r.reportDateWasOverride)return;
      if(freshInfo.date===r.reportDate&&freshInfo.hour===r.reportHour)return;
      const caughtUp=priceMap[freshInfo.date]!=null||(latestPriceDate&&latestPriceDate>freshInfo.date);
      if(!caughtUp)return; // try again once price data for the corrected date exists
      const {price:priceAtReport,sameDayClose,priorDayClose}=_mhPriceAtReport(priceMap,freshInfo,true);
      r.reportDate=freshInfo.date;r.reportHour=freshInfo.hour;
      r.reportDateSource=freshInfo.source||null;r.reportDateWasOverride=!!freshInfo.isOverride;
      r.priceAtReport=priceAtReport;r.priceCandidates={sameDayClose,priorDayClose};
      r.ttmPE=(priceAtReport!=null&&r.ttmEpsAsOfReport>0)?priceAtReport/r.ttmEpsAsOfReport:null;
    });

    // Step 1: consolidate any tracked group whose quarter has now reported.
    (histArr||[]).forEach(h=>{
      if(h.epsActual==null||!h.date)return;
      if(perm.some(r=>r.quarterEndDate===h.date))return; // already consolidated
      const gi=track.findIndex(g=>_mhDateDiffDays(g.targetQuarterEnd,h.date)<=_MH_TOLERANCE_DAYS);
      if(gi===-1||!track[gi].entries.length)return; // not a quarter we were tracking
      const g=track[gi];
      const reportInfo=_mhFindReportInfo(ticker,h.date);
      // Consolidation writes a PERMANENT, immutable record -- so it should
      // only happen once hist2y_'s price data has genuinely caught up to
      // the report date, not settle for a same-day fallback that can never
      // be corrected later. Yahoo's earningsHistoryYahoo and this app's
      // own price history are two independent feeds with no guaranteed
      // sync; if the actual EPS shows up before the price does, defer
      // rather than permanently bake in an approximation. Distinguishes
      // "hasn't caught up yet" (latestPriceDate not yet past reportDate --
      // wait for a later refresh) from "genuinely a non-trading day"
      // (latestPriceDate already past reportDate, exact date still
      // missing -- the existing prior-day-close fallback in
      // _mhPriceAtReport is legitimately correct here, not a data lag).
      const priceCaughtUp=priceMap[reportInfo?.date]!=null||(reportInfo?.date&&latestPriceDate&&latestPriceDate>reportInfo.date);
      if(reportInfo?.date&&!priceCaughtUp)return; // try again next refresh
      const {price:priceAtReport,sameDayClose,priorDayClose}=_mhPriceAtReport(priceMap,reportInfo,true);
      const {eps:ttmEps,components:ttmComponents}=_mhTtmEpsFromHistory(histArr,h.date,true);
      const first=g.entries[0],last=g.entries[g.entries.length-1];
      perm.push({
        quarterEndDate:h.date,reportDate:reportInfo?.date||null,reportHour:reportInfo?.hour||null,
        reportDateSource:reportInfo?.source||null,reportDateWasOverride:!!reportInfo?.isOverride,
        priceAtReport,priceCandidates:{sameDayClose,priorDayClose},
        ttmEpsAsOfReport:ttmEps,ttmComponents,
        ttmPE:(priceAtReport!=null&&ttmEps>0)?priceAtReport/ttmEps:null,
        epsActual:h.epsActual,epsEstimateQuarterly:h.epsEstimate,
        yahooAnnual:_mhYahooAnnualSnapshot(trendArr,snap?.peForward),
        firstSeen:{date:first.date,price:first.price,quarterlyEpsEst:first.quarterlyEpsEst,projTtmEps:first.projTtmEps,forwardPE:first.forwardPE,yahooAnnualFwdEps:first.yahooAnnualFwdEps,yahooForwardPE:first.yahooForwardPE},
        lastSeen:{date:last.date,price:last.price,quarterlyEpsEst:last.quarterlyEpsEst,projTtmEps:last.projTtmEps,forwardPE:last.forwardPE,yahooAnnualFwdEps:last.yahooAnnualFwdEps,yahooForwardPE:last.yahooForwardPE}
      });
      track.splice(gi,1);
    });
    perm.sort((a,b)=>a.quarterEndDate.localeCompare(b.quarterEndDate));

    // Step 2: append a dense snapshot for each currently-open quarter.
    (trendArr.filter(p=>p&&(p.period==='0q'||p.period==='+1q')&&p.endDate)).forEach(p=>{
      if(p.epsMean==null)return;
      // Guards against Yahoo's own modules disagreeing with each other
      // for a refresh or two: if earningsTrend has already rolled this
      // period's label forward onto a quarter that consolidation already
      // recorded (possible if earningsTrend updates before
      // earningsHistoryYahoo does, or vice versa across two refreshes),
      // don't re-open tracking for a quarter that's already permanently
      // closed.
      if(perm.some(r=>r.quarterEndDate===p.endDate))return;
      let g=track.find(x=>_mhDateDiffDays(x.targetQuarterEnd,p.endDate)<=_MH_TOLERANCE_DAYS);
      if(!g){g={targetQuarterEnd:p.endDate,entries:[]};track.push(g);}
      const lastEntry=g.entries[g.entries.length-1];
      // A previously-stored entry anchored to a non-trading date (the
      // exact bug just described) is unplottable forever unless corrected
      // -- the estimate alone not having changed isn't reason enough to
      // leave it stuck. Only treated as "misaligned" when priceMap has
      // real dates to check against; an empty priceMap on a very first
      // run isn't evidence of misalignment, just absence of data yet.
      const lastEntryMisaligned=lastEntry&&Object.keys(priceMap).length>0&&priceMap[lastEntry.date]==null;
      if(lastEntry&&lastEntry.quarterlyEpsEst===p.epsMean&&!lastEntryMisaligned)return; // no change, already correctly anchored
      const price=priceMap[today]??snap.price??null;
      const projTtmEps=_mhProjectedTtmEps(histArr,p.endDate,p.epsMean);
      const yahooSnap=_mhYahooAnnualSnapshot(trendArr,snap?.peForward);
      const newEntry={date:today,price,quarterlyEpsEst:p.epsMean,projTtmEps,
        forwardPE:(price!=null&&projTtmEps>0)?price/projTtmEps:null,
        yahooAnnualFwdEps:p.period==='0q'?yahooSnap.epsMean0y:yahooSnap.epsMean1y,
        yahooForwardPE:yahooSnap.peForward};
      if(lastEntry&&lastEntryMisaligned&&lastEntry.quarterlyEpsEst===p.epsMean){
        // Same estimate as before, just needed its anchor corrected --
        // replace in place rather than growing the array with a duplicate.
        g.entries[g.entries.length-1]=newEntry;
      }else{
        g.entries.push(newEntry);
      }
    });
    // Cap track to 2 groups (only 0q/+1q should ever exist) -- but never
    // evict a group whose quarter has already reported (targetQuarterEnd
    // in the past) and is simply waiting on Step 1's deferral above to
    // resolve. Evicting one of those by position, rather than by whether
    // it's actually done, would permanently orphan it: once gone from
    // track, Step 1 can never find it again to consolidate, even after
    // the price data it was waiting on finally arrives.
    const overdue=track.filter(g=>g.targetQuarterEnd<=today);
    const notYetDue=track.filter(g=>g.targetQuarterEnd>today);
    track=[...overdue,...notYetDue.slice(-2)];

    S.set(trackKey,track);
    S.set(permKey,perm);
  }catch(e){console.warn('Multiple history update failed:',ticker,e?.message);}
}

// ── Next-FY Multiple & Price Target (a second, separate card) ──────────────
// Tracks the mainstream "next fiscal year" forward multiple -- the figure
// Cramer and most analyst coverage actually mean by "next year's earnings
// multiple" -- as its own thing, deliberately not merged into the Multiple
// History card above. That card is a TTM-composite basis (3 trailing
// actuals + the current quarter's estimate); this one is always price ÷
// next-FY consensus EPS, full stop. They're genuinely different metrics,
// not two views of the same one, so keeping them as separate cards avoids
// reintroducing the exact seam we worked to eliminate within card 1.
//
// Storage is simpler than card 1's: no BMO/AMC precision needed (nothing
// here anchors to a specific announcement), no price-catch-up deferral (no
// official report moment to wait on -- archive immediately using today's
// price the moment a rollover is detected), no override reconciliation
// (nothing here ties to the earnings-date cache at all). And since a
// fiscal year naturally produces far fewer real revisions than a single
// quarter does in a shorter window, the whole year's tracked series can be
// kept permanently once it resolves, not compressed to first/last the way
// card 1's quarterly tracking needed to be.
//
//  nextfy_track_<ticker>: {targetFYEnd, entries:[{date,price,nextFYEps,
//    multiple}]} -- dense, temporary, ONE series (unlike card 1's up-to-2
//    groups, since there's only ever one "+1y" period at a time).
//  nextfy_hist_<ticker>: [{fyEndDate,resolvedDate,entries:[...]}] --
//    permanent, one record per completed fiscal year, keeping the FULL
//    series (not just first/last -- see storage-size reasoning above).

function _updateNextFYHistory(ticker,snap,hist2yCache){
  try{
    const trendArr=snap?.earningsTrend;
    if(!trendArr?.length)return;
    const p1y=trendArr.find(p=>p&&p.period==='+1y'&&p.endDate&&p.epsMean!=null);
    if(!p1y)return;
    const priceMap=_mhPriceMap(hist2yCache); // reused: generic date->price lookup, not card-1-specific logic
    const latestPriceDate=Object.keys(priceMap).sort().pop()||null;
    const today=latestPriceDate||_tkDateStr(Math.floor(Date.now()/1000));
    const trackKey='nextfy_track_'+ticker,histKey='nextfy_hist_'+ticker;
    let track=S.get(trackKey)||null;
    let hist=S.get(histKey)||[];

    // Rollover: the fiscal year "+1y" now points to is different from the
    // one we were tracking. Don't commit to archiving on a single fetch's
    // say-so -- Yahoo's own +1y math can occasionally glitch for one
    // refresh and then revert, and an immediate rollover on that alone
    // would archive a perfectly good, still-current fiscal year and start
    // spurious tracking for nothing. Require the SAME new end date to
    // show up on two CONSECUTIVE fetches before treating it as real: a
    // glitch that reverts never accumulates the second confirmation,
    // while a genuine rollover (which persists on every subsequent fetch
    // until the NEXT real one) naturally confirms itself on the very next
    // call. Also require the new date to be chronologically plausible --
    // strictly LATER than the current one, by roughly a fiscal year (a
    // 52/53-week fiscal calendar can drift a bit, hence the wide-ish
    // band) -- since two observations of an equally-implausible glitch
    // (e.g. two stale-cache reads in a row) would otherwise still pass
    // the confirmation check alone.
    if(track&&track.targetFYEnd!==p1y.endDate){
      if(track.pendingFYEnd===p1y.endDate){
        const gapDays=_mhDateDiffDays(p1y.endDate,track.targetFYEnd);
        const isForward=new Date(p1y.endDate)>new Date(track.targetFYEnd);
        if(isForward&&gapDays>=300&&gapDays<=430){
          if(track.entries.length){
            hist.push({fyEndDate:track.targetFYEnd,resolvedDate:today,entries:track.entries});
            hist.sort((a,b)=>a.fyEndDate.localeCompare(b.fyEndDate));
          }
          track=null;
        }else{
          // Confirmed twice, but not a chronologically plausible new
          // fiscal year -- more likely two reads of the same lingering
          // bad data than a real rollover. Leave the existing track
          // alone; clear the pending marker so a genuinely different
          // (plausible) value later gets its own fresh two-fetch check
          // rather than being silently pre-confirmed by this one.
          track.pendingFYEnd=null;
          S.set(trackKey,track);S.set(histKey,hist);
          return;
        }
      }else{
        // First time seeing this particular new end date -- note it and
        // wait for the next fetch to confirm; don't touch the existing
        // track yet.
        track.pendingFYEnd=p1y.endDate;
        S.set(trackKey,track);S.set(histKey,hist);
        return;
      }
    }else if(track&&track.pendingFYEnd!=null){
      // This fetch matches what we already had after all -- the earlier
      // "new" reading didn't stick. Clear the stale pending marker.
      track.pendingFYEnd=null;
    }
    if(!track)track={targetFYEnd:p1y.endDate,entries:[]};

    const lastEntry=track.entries[track.entries.length-1];
    // Same self-heal as card 1's fwdpe_track_: an entry anchored to a
    // non-trading date is unplottable until corrected, regardless of
    // whether the estimate itself has also changed.
    const lastEntryMisaligned=lastEntry&&Object.keys(priceMap).length>0&&priceMap[lastEntry.date]==null;
    if(!(lastEntry&&lastEntry.nextFYEps===p1y.epsMean&&!lastEntryMisaligned)){
      const price=priceMap[today]??snap.price??null;
      const newEntry={date:today,price,nextFYEps:p1y.epsMean,
        multiple:(price!=null&&p1y.epsMean>0)?price/p1y.epsMean:null};
      if(lastEntry&&lastEntryMisaligned&&lastEntry.nextFYEps===p1y.epsMean){
        track.entries[track.entries.length-1]=newEntry;
      }else{
        track.entries.push(newEntry);
      }
    }

    S.set(trackKey,track);
    S.set(histKey,hist);
  }catch(e){console.warn('Next-FY history update failed:',ticker,e?.message);}
}


// in `labels` (most recent step with date<=t) -- null before the first
// step or where a price isn't known for that date. Used for both the TTM
// line (steps = permanent quarterly anchors) and the forward line (steps =
// the nearest tracked quarter's dense revisions), so both share one
// piecewise-constant-EPS-over-dense-price algorithm.
function _mhPiecewiseMultiple(steps,labels,priceByLabel,withSource){
  const sorted=(steps||[]).filter(s=>s.eps>0&&s.date).sort((a,b)=>a.date.localeCompare(b.date));
  if(!sorted.length)return withSource?{values:labels.map(()=>null),sources:labels.map(()=>null)}:labels.map(()=>null);
  let si=0;const values=[],sources=[];
  labels.forEach(d=>{
    if(d<sorted[0].date){values.push(null);sources.push(null);return;}
    while(si+1<sorted.length&&sorted[si+1].date<=d)si++;
    const price=priceByLabel[d];
    values.push(price!=null?price/sorted[si].eps:null);
    sources.push(sorted[si].source||null);
  });
  return withSource?{values,sources}:values;
}

function _buildMultipleHistoryCard(ticker){
  const perm=S.get('multiple_hist_'+ticker)||[];
  const track=S.get('fwdpe_track_'+ticker)||[];
  const hasAny=perm.length||track.some(g=>g.entries.length);
  // Same collapse/expand pattern as the Guide sections (.gs-header/.gs-body/
  // .gs-chevron, .gs-body defaults to display:none via existing CSS -- no
  // new styles needed) -- default collapsed since this is raw diagnostic
  // data, not something to read on every visit, but kept available (not
  // removed) since it's genuinely useful for independently checking this
  // feature's numbers as it accumulates real quarters over time.
  const debugToggle=
    '<div class="gs-header" onclick="_mhToggleDebug()" style="margin-top:8px">'
    +'<span style="font-family:var(--mono);font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">Raw data (for verification)</span>'
    +'<span class="gs-chevron" id="mh-debug-chevron">&#9658;</span>'
    +'</div>';
  const legendHtml=hasAny
    ?'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:6px">'
     +'<span style="border-bottom:2px solid var(--accent);padding-bottom:1px">&nbsp;&nbsp;&nbsp;</span> Actual/tracked'
     +'&nbsp;&nbsp;&nbsp;<span style="border-bottom:2px dashed var(--text3);padding-bottom:1px">&nbsp;&nbsp;&nbsp;</span> Projected'
     +'</div>'
    :'';
  const body=hasAny
    ?legendHtml+'<div class="chart-wrap" style="height:140px"><canvas id="mh-price-chart"></canvas></div>'
     +'<div class="chart-wrap" style="height:140px;margin-top:4px"><canvas id="mh-mult-chart"></canvas></div>'
     +'<div id="mh-slider-container" style="margin-top:10px"></div>'
     +'<div class="commentary" style="margin-top:10px">One continuous multiple line: realized TTM P/E from past earnings reports, switching seamlessly to the current quarter\'s forward-estimate basis (still trailing-twelve-month, so no visual seam) as it develops. Solid = known or currently tracked. Dashed, past the "now" line = a projection -- drag the slider above to explore what price a different multiple implies at the next report, holding this quarter\'s EPS estimate fixed. Deliberately NOT the same figure as the "P/E (Forward)" tile above, which uses Yahoo\'s own next-fiscal-year estimate (a different, purely forward basis) -- the two numbers will often differ, sometimes by a lot for a fast-growing stock. Tap a point for whether it\'s realized, estimated, or projected.</div>'
     +debugToggle
     +'<div class="gs-body" id="mh-debug-body"><div id="mh-debug" style="font-family:var(--mono);font-size:10px;color:var(--text3);white-space:pre-wrap"></div></div>'
    :'<div class="commentary" style="margin-top:4px">Building history -- check back after the next earnings report. This chart accumulates from today forward; historical forward estimates can\'t be backfilled.</div>'
     +debugToggle
     +'<div class="gs-body" id="mh-debug-body">'
     +(()=>{
       // Covers the case where track/perm are BOTH completely empty (not
       // just containing unusable entries) -- _renderMultipleHistoryChart
       // never runs in that case (it early-returns before reaching its own
       // debug dump), so without this, this branch would be a dead end for
       // diagnosing "why is nothing here at all."
       const snapForDebug=S.get('snap_'+ticker);
       const trendForDebug=snapForDebug?.earningsTrend||[];
       return '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);white-space:pre-wrap">RAW STATE (for debugging):\n'
         +'snap.tsEpoch: '+(snapForDebug?.tsEpoch?new Date(snapForDebug.tsEpoch).toISOString():'null')+'\n'
         +'snap.peForward (Yahoo\'s own, top-of-page figure): '+snapForDebug?.peForward+'\n'
         +'earningsTrend (all 4 periods):\n'
         +trendForDebug.filter(p=>p).map(p=>'  '+p.period+': endDate='+JSON.stringify(p.endDate)+' epsMean='+p.epsMean+' growth='+p.growth+' revenueAvg='+p.revenueAvg).join('\n')+'\n'
         +'fwdpe_track_'+ticker+': '+JSON.stringify(track)+'\n'
         +'multiple_hist_'+ticker+': '+JSON.stringify(perm)+'</div>';
     })()
     +'</div>';
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--accent)"></span>Multiple History (TTM &amp; Forward P/E)</div>'
    +'<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:8px">TTM-composite basis -- trailing quarters + this quarter\'s estimate'
    +(()=>{const snap=S.get('snap_'+ticker);const fl=snap?_earningsFreshnessLabel(snap.earningsDate,snap.earningsHour,snap.summaryTsEpoch):null;return fl?' &middot; <span style="color:var(--text2)">'+fl+'</span>':'';})()
    +'</div>'
    +body+'</div>';
}

// Simple show/hide toggle for the Multiple History card's raw-data section
// -- deliberately not persisted across renders/sessions the way Guide
// sections are (this panel fully regenerates on every render anyway), just
// a plain default-collapsed/click-to-expand control.
function _mhToggleDebug(){
  const bodyEl=document.getElementById('mh-debug-body');
  const chev=document.getElementById('mh-debug-chevron');
  if(!bodyEl)return;
  const isOpen=bodyEl.classList.contains('open');
  bodyEl.classList.toggle('open',!isOpen);
  if(chev)chev.classList.toggle('open',!isOpen);
}

function _renderMultipleHistoryChart(ticker,hist2y){
  const perm=S.get('multiple_hist_'+ticker)||[];
  const track=S.get('fwdpe_track_'+ticker)||[];
  if(!perm.length&&!track.some(g=>g.entries.length))return;
  const snap=S.get('snap_'+ticker);

  // Labels: permanent-record dates that fall before hist2y's dense window,
  // plus every hist2y date (dense), plus ONE appended future label (the
  // projection boundary) -- see below. Sparse points beyond the dense
  // window stay sparse by design -- no daily price exists for them beyond
  // our own stored anchors.
  const histLabels=(hist2y?.timestamps||[]).map(d=>_tkDateStr(d)).filter(Boolean);
  const earliestDense=histLabels[0]||null;
  const sparseLabels=perm.map(r=>r.reportDate||r.quarterEndDate).filter(d=>d&&(!earliestDense||d<earliestDense));
  const nowLabel=histLabels[histLabels.length-1]||null; // most recent real trading day, not literal calendar-today

  // Nearest tracked quarter (soonest targetQuarterEnd) -- the further-out
  // quarter's dense data is still stored for future use, just not plotted
  // alongside this one in this pass.
  const sortedGroups=track.slice().sort((a,b)=>a.targetQuarterEnd.localeCompare(b.targetQuarterEnd));
  const nearestGroup=sortedGroups[0];

  // Future projection boundary: the next expected announcement date if
  // known (Finnhub-sourced, an actual announcement-date estimate), falling
  // back to the tracked quarter's fiscal period-end if that's missing.
  // On the ticker's own earnings day itself -- before the print has posted
  // and the quarter has rolled over -- that boundary IS today, which would
  // otherwise collapse the projection zone to zero width and silently hide
  // the slider. In that case, fall back further to the NEXT tracked
  // quarter's period-end, so there's still a real future point to project
  // toward. Skipped entirely (no future zone drawn) only if nothing further
  // out is available either.
  let boundaryDate=snap?.earningsDate||nearestGroup?.targetQuarterEnd||null;
  if(boundaryDate&&nowLabel&&boundaryDate<=nowLabel){
    boundaryDate=sortedGroups[1]?.targetQuarterEnd||null;
  }
  const futureLabel=(boundaryDate&&nowLabel&&boundaryDate>nowLabel)?boundaryDate:null;
  // Computed once, early, so both the slider's text and the chart's
  // boundary marker can reference the same value without ordering issues.
  const boundaryDateLabel=futureLabel?new Date(futureLabel+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):null;

  // The chart uses a category (equally-spaced) x-axis, same as every other
  // chart in this app -- fine for dense daily data, but a SINGLE label
  // placed 2+ months past "now" would get exactly one tick of width, the
  // same as one trading day, visually erasing the gap and making "now"
  // and the projected point look like they're at the same spot even
  // though their indices are genuinely different. Filling in one label
  // per calendar day between "now" and the boundary date gives the
  // projected segment width proportionate to how far out it actually is.
  let futureLabels=[];
  if(futureLabel&&nowLabel){
    const start=new Date(nowLabel+'T12:00:00Z'),end=new Date(futureLabel+'T12:00:00Z');
    const totalDays=Math.round((end-start)/86400000);
    for(let d=1;d<=totalDays;d++)futureLabels.push(_tkDateStr(new Date(start.getTime()+d*86400000)));
  }

  const labels=[...new Set([...sparseLabels,...histLabels,...futureLabels])].sort();
  const nowIdx=nowLabel?labels.indexOf(nowLabel):-1;
  const futureIdx=futureLabel?labels.indexOf(futureLabel):-1; // last of futureLabels == boundaryDate itself

  // Price series: dense close where available, else the stored
  // priceAtReport. Everything past "now" is filled below.
  const denseByLabel={};histLabels.forEach((d,i)=>{denseByLabel[d]=hist2y.closes[i];});
  const sparsePriceByLabel={};perm.forEach(r=>{const d=r.reportDate||r.quarterEndDate;if(d)sparsePriceByLabel[d]=r.priceAtReport;});
  const priceSeries=labels.map(d=>denseByLabel[d]??sparsePriceByLabel[d]??null);
  const nowPriceValue=nowIdx>=0?priceSeries[nowIdx]:null;

  // What-if slider basis: the EPS estimate for whichever quarter is
  // currently tracked (constant for the rest of this quarter, by
  // construction), and the multiple that's currently implied by it --
  // both needed up front, since the slider's DEFAULT value has to drive
  // the very first render, not just user interaction. Rounding the
  // default to the nearest integer (matching the slider's integer step)
  // means the initial line already reflects where the slider will sit,
  // rather than snapping to a slightly different value the moment it's
  // first touched.
  // Falls back through progressively older tracked entries to find the
  // most recent one with a genuinely positive EPS, rather than strictly
  // the literal last entry -- a single bad/missing value on the newest
  // entry (a real estimate swing, or a data hiccup) shouldn't silently
  // disable the slider when perfectly good data sits one entry back. Most
  // tickers never need more than one step back; this only matters for a
  // name whose forward EPS is thin enough that one revision can tip a
  // single point to zero or negative.
  const currentEps=(()=>{
    const entries=nearestGroup?.entries;
    if(!entries?.length)return null;
    for(let i=entries.length-1;i>=0;i--){
      if(entries[i].projTtmEps>0)return entries[i].projTtmEps;
    }
    return null;
  })();
  // The single upcoming quarter's own estimate, distinct from currentEps
  // above (which is the TTM-basis figure -- 3 trailing actuals + this
  // estimate -- actually used in the multiple/price math throughout this
  // chart). Surfaced separately so it's never ambiguous which number is
  // driving the slider's calculation.
  const currentQuarterlyEps=nearestGroup?.entries?.length?nearestGroup.entries[nearestGroup.entries.length-1].quarterlyEpsEst:null;
  const currentMultiple=(nowPriceValue!=null&&currentEps>0)?nowPriceValue/currentEps:null;
  const sliderApplicable=futureIdx>nowIdx&&nowIdx>=0&&currentEps>0&&currentMultiple>0;
  const defaultSliderVal=sliderApplicable?Math.round(currentMultiple*2)/2:null; // nearest 0.5, matching the slider's step
  const defaultTargetPrice=sliderApplicable?defaultSliderVal*currentEps:null;

  // Every label past "now" gets filled by a straight-line interpolation
  // from today's real price to the target implied by the (default, until
  // dragged) slider multiple times the constant EPS -- holding EPS fixed
  // and letting price move linearly is what makes the multiple move
  // linearly too, automatically, once recomputed as price/EPS below.
  // Falls back to a flat hold (the old behavior) only when there's no
  // valid EPS/multiple to build a slider from at all.
  if(nowIdx>=0){
    if(sliderApplicable){
      for(let i=nowIdx+1;i<labels.length;i++){
        const t=(i-nowIdx)/(futureIdx-nowIdx);
        priceSeries[i]=nowPriceValue+t*(defaultTargetPrice-nowPriceValue);
      }
    }else{
      const flatPrice=priceSeries[nowIdx];
      for(let i=nowIdx+1;i<labels.length;i++)priceSeries[i]=flatPrice;
    }
  }
  const priceByLabel={};labels.forEach((d,i)=>{priceByLabel[d]=priceSeries[i];});

  // ONE continuous multiple line -- realized TTM steps (from permanent
  // records) and the current quarter's forward-estimate steps (from dense
  // tracking) merged into a single sorted step list, so the line switches
  // basis at each earnings date without a visual seam. `source` on each
  // step (tagged below) flows through to the tooltip so a point can still
  // say whether it's realized or estimated, without needing two datasets.
  const ttmSteps=perm.filter(r=>r.ttmEpsAsOfReport>0).map(r=>({date:r.reportDate||r.quarterEndDate,eps:r.ttmEpsAsOfReport,source:'realized'}));
  const ttmStepDates=new Set(ttmSteps.map(s=>s.date));
  // Consolidation (writing the realized anchor) and starting to track the
  // next quarter both happen in the same refresh pass, dated to the same
  // day -- so a forward-tracking entry can land on the exact same calendar
  // date as the realized report it followed. Nudged one day later so the
  // report day itself shows the actual print, not a same-day head start on
  // the next quarter's estimate. Only affects this transient render-time
  // array, not what's actually stored in fwdpe_track_.
  const fwdSteps=(nearestGroup?.entries||[]).filter(e=>e.projTtmEps>0).map(e=>{
    let d=e.date;
    if(ttmStepDates.has(d))d=_tkDateStr(new Date(new Date(d+'T12:00:00Z').getTime()+86400000));
    return{date:d,eps:e.projTtmEps,source:'estimate'};
  });
  const combinedSteps=[...ttmSteps,...fwdSteps];
  const {values:multSeries,sources:multSources}=_mhPiecewiseMultiple(combinedSteps,labels,priceByLabel,true);
  // Recomputed directly from the interpolated price above (price/EPS),
  // not re-derived through the piecewise walk -- keeps the two charts
  // mathematically locked together by construction, same principle as
  // the slider-drag handler below.
  if(nowIdx>=0){
    if(sliderApplicable){
      for(let i=nowIdx+1;i<labels.length;i++){multSeries[i]=priceSeries[i]/currentEps;multSources[i]='projected';}
    }else{
      const flatMult=multSeries[nowIdx];
      for(let i=nowIdx+1;i<labels.length;i++){multSeries[i]=flatMult;multSources[i]='projected';}
    }
  }

  // Anchor dots at realized report dates get a bigger, solid-colored
  // point; the future (projected) point gets its own smaller, distinct
  // marker so it reads as "manufactured," not real data. Every spacer day
  // in between stays undotted -- only the true boundary date (futureIdx)
  // gets a visible marker, not all the days leading up to it.
  const ttmAnchorDates=new Set(perm.map(r=>r.reportDate||r.quarterEndDate));
  const multPointRadius=labels.map((d,i)=>ttmAnchorDates.has(d)?4:(i===futureIdx?3:0));
  const multPointColor=labels.map((d,i)=>ttmAnchorDates.has(d)?'rgba(0,212,170,1)':(i===futureIdx?'rgba(139,143,168,0.9)':'rgba(0,212,170,1)'));

  // A point with no non-null neighbor on either side gets a small visible
  // dot -- otherwise Chart.js draws nothing for it at all (no line segment
  // to connect, and pointRadius:0 hides the dot too). This is the normal
  // state right after this feature starts tracking a ticker, before a
  // second nearby point exists to form a line.
  multSeries.forEach((v,i)=>{
    if(v==null||multPointRadius[i]>0)return;
    const prevNull=i===0||multSeries[i-1]==null;
    const nextNull=i===multSeries.length-1||multSeries[i+1]==null;
    if(prevNull&&nextNull)multPointRadius[i]=3;
  });

  // Self-diagnostic: always dump raw stored state, not just when the
  // forward line looks broken. Screenshotting this is the fastest way to
  // get real ground truth off an iPhone-only workflow (no Mac/cable Web
  // Inspector needed) -- reasoning from chart appearance alone hasn't been
  // reliable enough to keep debugging blind.
  const debugEl=document.getElementById('mh-debug');
  if(debugEl){
    const histForDebug=snap?.earningsHistoryYahoo||[];
    const trendForDebug=snap?.earningsTrend||[];
    const tqe=nearestGroup?.targetQuarterEnd;
    const priorCount=tqe?histForDebug.filter(h=>h.epsActual!=null&&h.date&&h.date<tqe).length:null;
    debugEl.textContent='RAW STATE (for debugging):\n'
      +'snap.tsEpoch: '+(snap?.tsEpoch?new Date(snap.tsEpoch).toISOString():'null')+'\n'
      +'snap.peForward (Yahoo\'s own, top-of-page figure): '+snap?.peForward+'\n'
      +'snap.earningsDate (used as the future boundary, if present): '+snap?.earningsDate+'\n'
      +'earningsTrend (all 4 periods):\n'
      +trendForDebug.filter(p=>p).map(p=>'  '+p.period+': endDate='+JSON.stringify(p.endDate)+' epsMean='+p.epsMean+' growth='+p.growth+' revenueAvg='+p.revenueAvg).join('\n')+'\n'
      +'earningsHistoryYahoo ('+histForDebug.length+' entries):\n'
      +histForDebug.map(h=>'  '+h.date+': actual='+h.epsActual+' est='+h.epsEstimate).join('\n')+'\n'
      +'fwdpe_track_'+ticker+' ('+track.length+' groups):\n'
      +track.map(g=>'  targetQuarterEnd='+JSON.stringify(g.targetQuarterEnd)+' entries='+JSON.stringify(g.entries)).join('\n')+'\n'
      +'multiple_hist_'+ticker+' ('+perm.length+' records):\n'
      +perm.map(r=>'  '+JSON.stringify(r)).join('\n')+'\n'
      +'nearestGroup targetQuarterEnd: '+JSON.stringify(tqe)+'\n'
      +'boundaryDate used: '+JSON.stringify(boundaryDate)+'\n'
      +(tqe?'prior actuals for nearestGroup (need 3): '+priorCount:'');
  }

  // Slider control: lets the multiple past "now" be dragged rather than
  // just held at its default value. Reset on every fresh render (not
  // persisted) -- this is a what-if exploration tool, not a saved setting.
  // Global state (window._mhSliderState), same pattern as the chart
  // instances themselves (window._mhPriceChart/_mhMultChart) -- always
  // reassigned here (even to null) so switching tickers can't leave a
  // previous ticker's target stuck on screen.
  const sliderEl=document.getElementById('mh-slider-container');
  if(sliderEl){
    if(sliderApplicable){
      sliderEl.innerHTML=
        '<div style="font-family:var(--mono);font-size:10px;color:var(--text2);margin-bottom:6px">Drag to see the price at a different multiple -- this quarter\'s earnings estimate stays fixed.</div>'
        +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">'
        +'<span style="font-family:var(--mono);font-size:10px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">What-if: multiple at next report ('+boundaryDateLabel+')</span>'
        +'<span id="mh-slider-label" style="font-family:var(--mono);font-size:11px;color:var(--accent);font-weight:600">'+defaultSliderVal.toFixed(1)+'x &rarr; $'+defaultTargetPrice.toFixed(2)+'</span>'
        +'</div>'
        +'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:4px">Fwd qtr EPS (est.): $'+(currentQuarterlyEps!=null?currentQuarterlyEps.toFixed(2):'N/A')+' &middot; TTM-basis EPS held constant: $'+currentEps.toFixed(2)+'</div>'
        +'<input type="range" id="mh-mult-slider" min="'+(Math.max(0.5,Math.round(currentMultiple*0.5*2)/2))+'" max="'+(Math.round(currentMultiple*1.5*2)/2)+'" step="0.5" value="'+defaultSliderVal+'" style="width:100%" oninput="_mhOnSliderInput(&quot;'+ticker+'&quot;)">';
    }else{
      sliderEl.innerHTML='';
    }
  }
  window._mhSliderState=sliderApplicable?{
    ticker,nowIdx,futureIdx,currentEps,
    basePriceSeries:priceSeries.slice(), // clean "now" anchor, independent of whatever the slider does afterward
    sliderVal:defaultSliderVal,targetPrice:defaultTargetPrice
  }:null;

  const priceCtx=document.getElementById('mh-price-chart')?.getContext('2d');
  const multCtx=document.getElementById('mh-mult-chart')?.getContext('2d');
  if(!priceCtx||!multCtx)return;
  if(window._mhPriceChart)window._mhPriceChart.destroy();
  if(window._mhMultChart)window._mhMultChart.destroy();

  const dispLabels=labels.map(d=>{const dt=new Date(d);return dt.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'2-digit'});});
  // (boundaryDateLabel computed earlier, alongside boundaryDate/futureLabel)

  // "Now" marker -- a gentle vertical reference line shared by both panels
  // so it's obvious, at a glance, where real data ends and the flat
  // projection begins. Same afterDraw technique already used for the
  // earnings-date and RSI threshold lines elsewhere on this page -- see
  // renderRelPerfChart.
  const _mhNowLinePlugin={
    id:'mhNowLine',
    afterDraw(chart){
      if(nowIdx<0)return;
      const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
      const xPx=xs.getPixelForValue(nowIdx);
      c.save();
      c.setLineDash([3,3]);c.lineWidth=1;c.strokeStyle='rgba(139,143,168,0.35)';
      c.beginPath();c.moveTo(xPx,ys.top);c.lineTo(xPx,ys.bottom);c.stroke();
      c.setLineDash([]);
      c.font='8px DM Mono,monospace';c.fillStyle='rgba(139,143,168,0.6)';
      // With a future point now almost always present past "now", there's
      // usually room to the right -- but keep the edge-overflow guard for
      // the case where boundaryDate is missing and "now" is still the
      // rightmost label.
      if(xs.right-xPx<24){c.textAlign='right';c.fillText('now',xPx-4,ys.top+9);}
      else{c.textAlign='left';c.fillText('now',xPx+3,ys.top+9);}
      // Boundary-date marker at the right edge, mirroring "now" on the
      // opposite end of the projected segment -- states explicitly what
      // calendar date the chart's right edge represents, rather than
      // leaving it to be inferred from the auto-generated x-axis ticks
      // (maxTicksLimit thins them out, and isn't guaranteed to land
      // exactly on this specific date).
      if(boundaryDateLabel){
        const bxPx=xs.getPixelForValue(futureIdx);
        c.setLineDash([3,3]);c.strokeStyle='rgba(139,143,168,0.35)';
        c.beginPath();c.moveTo(bxPx,ys.top);c.lineTo(bxPx,ys.bottom);c.stroke();
        c.setLineDash([]);
        c.textAlign='right';
        c.fillText(boundaryDateLabel,bxPx-4,ys.top+38);
      }
      c.restore();
    }
  };

  // Segment dashing: only the final segment (now -> future point) is
  // dashed, marking it as a projection rather than real data. Same
  // segment-callback technique already used in renderHVRChart.
  const _dashPastNow=ctx=>(nowIdx>=0&&ctx.p0DataIndex>=nowIdx)?[4,3]:undefined;

  const priceSourceLabel=i=>i===futureIdx?' (projected)':'';
  const multSourceLabel=i=>{
    const s=multSources[i];
    return s==='realized'?' (realized)':s==='estimate'?' (estimate)':s==='projected'?' (projected)':'';
  };

  // Target-value callout, shared by both charts: floats near the TOP of
  // the chart (not pinned to wherever the target point's y-value happens
  // to land, since a big multiple swing could push that near the very
  // top or bottom edge) and pinned to a fixed top-right corner rather
  // than tracking the target point's own x-position -- a corner the
  // plotted line rarely passes directly through, so the number stays
  // readable instead of sitting on top of the data it's describing. A
  // small dot at the true point plus a thin connecting line keeps the
  // floating label visually tied to what it's actually describing even
  // though it isn't positioned right on top of it.
  function _mhTargetLabelPlugin(getPointValue,formatText){
    return{id:'mhTargetLabel',afterDraw(chart){
      const state=window._mhSliderState;
      if(!state||state.futureIdx<0)return;
      const pointVal=getPointValue(state);
      if(pointVal==null)return;
      const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
      const xPx=xs.getPixelForValue(state.futureIdx);
      const yPoint=ys.getPixelForValue(pointVal);
      const text=formatText(state);
      c.save();
      c.font='bold 10px DM Mono,monospace';
      const textW=c.measureText(text).width;
      const labelY=ys.top+14;
      const labelX=xs.right-textW-8; // fixed corner, never tracks the point -- guarantees no clipping and stays clear of the line
      c.setLineDash([2,2]);c.strokeStyle='rgba(139,143,168,0.4)';c.lineWidth=1;
      c.beginPath();c.moveTo(xPx,yPoint);c.lineTo(labelX+textW/2,labelY+8);c.stroke();
      c.setLineDash([]);
      c.fillStyle='rgba(139,143,168,0.95)';
      c.beginPath();c.arc(xPx,yPoint,3,0,Math.PI*2);c.fill();
      c.fillRect(labelX-4,labelY-3,textW+8,15);
      c.fillStyle='#0a0b0f';c.textAlign='left';
      c.fillText(text,labelX,labelY+8);
      c.restore();
    }};
  }
  const _mhPriceTargetPlugin=_mhTargetLabelPlugin(s=>s.targetPrice,s=>'$'+s.targetPrice.toFixed(2));
  const _mhMultTargetPlugin=_mhTargetLabelPlugin(s=>s.sliderVal,s=>s.sliderVal.toFixed(1)+'x');

  window._mhPriceChart=new Chart(priceCtx,{
    type:'line',
    data:{labels:dispLabels,datasets:[{label:'Price',data:priceSeries,borderColor:'rgba(79,195,247,0.9)',borderWidth:1.5,pointRadius:labels.map((d,i)=>i===futureIdx?3:0),pointBackgroundColor:'rgba(79,195,247,0.9)',spanGaps:false,tension:0.1,segment:{borderDash:_dashPastNow}}]},
    options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>'$'+c.parsed.y?.toFixed(2)+priceSourceLabel(c.dataIndex)}}},
      scales:{x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{ticks:{color:'#555870',font:{size:8},callback:v=>'$'+v},grid:{color:'#2a2e38'}}}},
    plugins:sliderApplicable?[_mhNowLinePlugin,_mhPriceTargetPlugin]:[_mhNowLinePlugin]
  });
  window._mhMultChart=new Chart(multCtx,{
    type:'line',
    data:{labels:dispLabels,datasets:[
      {label:'P/E',data:multSeries,borderColor:'rgba(0,212,170,0.9)',borderWidth:1.5,pointRadius:multPointRadius,pointBackgroundColor:multPointColor,spanGaps:false,tension:0,segment:{borderDash:_dashPastNow}}
    ]},
    options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>'P/E: '+c.parsed.y?.toFixed(1)+'x'+multSourceLabel(c.dataIndex)}}},
      scales:{x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{ticks:{color:'#555870',font:{size:8},callback:v=>(Math.round(v*100)/100)+'x'},grid:{color:'#2a2e38'}}}},
    plugins:sliderApplicable?[_mhNowLinePlugin,_mhMultTargetPlugin]:[_mhNowLinePlugin]
  });
}

// Slider drag handler -- recomputes the linear-interpolated projected
// segment on both charts from the same clean "now" anchor every time
// (never compounding off the previous drag position), so dragging back
// and forth stays numerically exact rather than drifting. update('none')
// skips Chart.js's animation so dragging feels immediate, not laggy.
function _mhOnSliderInput(ticker){
  const state=window._mhSliderState;
  const slider=document.getElementById('mh-mult-slider');
  const priceChart=window._mhPriceChart,multChart=window._mhMultChart;
  if(!state||state.ticker!==ticker||!slider||!priceChart||!multChart)return;
  const{nowIdx,futureIdx,currentEps,basePriceSeries}=state;
  if(nowIdx<0||futureIdx<=nowIdx||currentEps==null)return;
  const sliderVal=Math.round(parseFloat(slider.value)*2)/2; // snap to a clean 0.5 step, guards against float drift from the input element
  const nowPrice=basePriceSeries[nowIdx];
  const targetPrice=sliderVal*currentEps;
  const priceData=priceChart.data.datasets[0].data;
  const multData=multChart.data.datasets[0].data;
  for(let i=nowIdx;i<=futureIdx;i++){
    const t=(i-nowIdx)/(futureIdx-nowIdx);
    const p=nowPrice+t*(targetPrice-nowPrice);
    priceData[i]=p;
    multData[i]=p/currentEps;
  }
  state.sliderVal=sliderVal;state.targetPrice=targetPrice;
  const label=document.getElementById('mh-slider-label');
  if(label)label.textContent=sliderVal.toFixed(1)+'x \u2192 $'+targetPrice.toFixed(2);
  priceChart.update('none');
  multChart.update('none');
}

// Pure transformation of recorded observations; rows are newest first.
function _nextFYRevisionRows(entries){
  if(!Array.isArray(entries))return [];
  return entries.map((e,i)=>{
    const prev=i?entries[i-1]:null;
    const eps=(typeof e?.nextFYEps==='number'&&Number.isFinite(e.nextFYEps))?e.nextFYEps:null;
    const old=(typeof prev?.nextFYEps==='number'&&Number.isFinite(prev.nextFYEps))?prev.nextFYEps:null;
    const delta=(i&&eps!==null&&old!==null)?eps-old:null;
    return {date:e?.date??null,eps,delta,deltaPct:delta!==null&&old!==0?delta/Math.abs(old)*100:null,
      multiple:typeof e?.multiple==='number'&&Number.isFinite(e.multiple)?e.multiple:null,isFirst:i===0};
  }).map((row,i)=>({...row,_recordIndex:i})).sort((a,b)=>{
    // Dates can repeat or move backwards when cached price history lags.
    // Sort for display only; deltas were computed in original recording order.
    const ad=typeof a.date==='string'?a.date:'';
    const bd=typeof b.date==='string'?b.date:'';
    return bd.localeCompare(ad)||b._recordIndex-a._recordIndex;
  }).map(({_recordIndex,...row})=>row);
}

function _nextFYRevisionTable(entries){
  const rows=_nextFYRevisionRows(entries);
  if(rows.length<2)return '<div style="color:var(--text3);font-size:10px">No revisions noticed yet -- only the initial estimate has been recorded.</div>';
  const fmt=(v,d)=>v===null?'--':v.toFixed(d);
  const signed=(v,d)=>v===null?'--':(v>0?'+':'')+v.toFixed(d);
  return rows.map(r=>{
    const color=r.delta===null?'var(--text3)':r.delta>0?'var(--green)':r.delta<0?'var(--red)':'var(--text3)';
    const change=r.isFirst?'first observed':signed(r.delta,Math.abs(r.delta??0)<0.005?4:2)+' ('+signed(r.deltaPct,2)+'%)';
    return '<div style="display:grid;grid-template-columns:75px 55px minmax(0,1fr) 43px;gap:5px;padding:5px 0;border-bottom:1px solid var(--border);font-family:var(--mono);font-size:9px;align-items:center">'
      +'<span style="color:var(--text3)">'+_escHtml(String(r.date??'--'))+'</span>'
      +'<span>$'+fmt(r.eps,2)+'</span>'
      +'<span style="color:'+color+';overflow-wrap:anywhere">'+_escHtml(change)+'</span>'
      +'<span style="text-align:right">'+(r.multiple===null?'--':fmt(r.multiple,1)+'x')+'</span></div>';
  }).join('');
}

function _nextFYRevisionSection(track,hist){
  const archived=(Array.isArray(hist)?hist:[]).slice().reverse().map((h,i)=>
    '<div class="gs-header" onclick="_nextFYToggleRevisions(\'nextfy-revisions-archive-'+i+'\',\'nextfy-revisions-chevron-'+i+'\')" style="margin-top:6px">'
    +'<span style="font-family:var(--mono);font-size:10px;color:var(--text3)">FY end '+_escHtml(String(h?.fyEndDate??'--'))+'</span>'
    +'<span class="gs-chevron" id="nextfy-revisions-chevron-'+i+'">&#9658;</span></div>'
    +'<div class="gs-body" id="nextfy-revisions-archive-'+i+'">'+_nextFYRevisionTable(h?.entries)+'</div>'
  ).join('');
  return '<div class="gs-header" onclick="_nextFYToggleRevisions(\'nextfy-revisions-body\',\'nextfy-revisions-chevron\')" style="margin-top:9px">'
    +'<span style="font-family:var(--mono);font-size:10px;color:var(--text2)">EPS estimate revisions noticed</span>'
    +'<span class="gs-chevron" id="nextfy-revisions-chevron">&#9658;</span></div>'
    +'<div class="gs-body" id="nextfy-revisions-body" style="max-height:180px;overflow-y:auto">'
    +'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin:6px 0">Current FY</div>'
    +_nextFYRevisionTable(track?.entries)+archived
    +'<div style="font-size:9px;color:var(--text3);margin-top:8px">Dates are when this app first noticed a new estimate. Revisions between refreshes can be missed, so this is a sampled record, not a complete change log.</div>'
    +'</div>';
}
function _nextFYToggleRevisions(bodyId,chevronId){
  const body=document.getElementById(bodyId),chevron=document.getElementById(chevronId);
  if(!body)return;
  const open=!body.classList.contains('open');
  body.classList.toggle('open',open);
  if(chevron)chevron.classList.toggle('open',open);
}

function _buildNextFYCard(ticker){
  const track=S.get('nextfy_track_'+ticker);
  const hist=S.get('nextfy_hist_'+ticker)||[];
  const hasAny=(track&&track.entries.length)||hist.length;
  const debugToggle=
    '<div class="gs-header" onclick="_nextFYToggleDebug()" style="margin-top:8px">'
    +'<span style="font-family:var(--mono);font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">Raw data (for verification)</span>'
    +'<span class="gs-chevron" id="nextfy-debug-chevron">&#9658;</span>'
    +'</div>';
  const legendHtml=hasAny
    ?'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:6px">'
     +'<span style="border-bottom:2px solid var(--accent2);padding-bottom:1px">&nbsp;&nbsp;&nbsp;</span> Actual/tracked'
     +'&nbsp;&nbsp;&nbsp;<span style="border-bottom:2px dashed var(--text3);padding-bottom:1px">&nbsp;&nbsp;&nbsp;</span> Projected'
     +'</div>'
    :'';
  const body=hasAny
    ?legendHtml+'<div class="chart-wrap" style="height:140px"><canvas id="nextfy-price-chart"></canvas></div>'
     +'<div class="chart-wrap" style="height:140px;margin-top:4px"><canvas id="nextfy-mult-chart"></canvas></div>'
     +_nextFYRevisionSection(track,hist)
     +'<div id="nextfy-slider-container" style="margin-top:10px"></div>'
     +'<div class="commentary" style="margin-top:10px">Price divided by next fiscal year\'s consensus EPS estimate -- the mainstream "next year\'s earnings multiple" figure most analyst coverage actually means, deliberately kept separate from the TTM-composite basis in the Multiple History card above (a different metric, not another view of the same one). Drag the slider to explore what price a different multiple implies by fiscal year-end, holding the next-FY EPS estimate fixed. Rolls to a new fiscal year automatically once this one\'s "+1y" target advances, archiving the prior year\'s full tracked series permanently.</div>'
     +debugToggle
     +'<div class="gs-body" id="nextfy-debug-body"><div id="nextfy-debug" style="font-family:var(--mono);font-size:10px;color:var(--text3);white-space:pre-wrap"></div></div>'
    :'<div class="commentary" style="margin-top:4px">Building history -- this accumulates from today forward as the next fiscal year\'s estimate gets revised; historical values can\'t be backfilled.</div>'
     +debugToggle
     +'<div class="gs-body" id="nextfy-debug-body">'
     +(()=>{
       const snapForDebug=S.get('snap_'+ticker);
       const trendForDebug=snapForDebug?.earningsTrend||[];
       return '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);white-space:pre-wrap">RAW STATE (for debugging):\n'
         +'snap.tsEpoch: '+(snapForDebug?.tsEpoch?new Date(snapForDebug.tsEpoch).toISOString():'null')+'\n'
         +'snap.peForward (Yahoo\'s own figure, for cross-check): '+snapForDebug?.peForward+'\n'
         +'earningsTrend +1y period: '+JSON.stringify(trendForDebug.find(p=>p?.period==='+1y'))+'\n'
         +'nextfy_track_'+ticker+': '+JSON.stringify(track)+'\n'
         +'nextfy_hist_'+ticker+': '+JSON.stringify(hist)+'</div>';
     })()
     +'</div>';
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--accent2)"></span>Next-FY Multiple &amp; Price Target</div>'
    +'<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:8px">Next fiscal year basis -- the figure most analyst coverage means by "next year\'s multiple"'
    +(()=>{const snap=S.get('snap_'+ticker);const fl=snap?_earningsFreshnessLabel(snap.earningsDate,snap.earningsHour,snap.summaryTsEpoch):null;return fl?' &middot; <span style="color:var(--text2)">'+fl+'</span>':'';})()
    +'</div>'
    +body+'</div>';
}

function _nextFYToggleDebug(){
  const bodyEl=document.getElementById('nextfy-debug-body');
  const chev=document.getElementById('nextfy-debug-chevron');
  if(!bodyEl)return;
  const isOpen=bodyEl.classList.contains('open');
  bodyEl.classList.toggle('open',!isOpen);
  if(chev)chev.classList.toggle('open',!isOpen);
}

function _renderNextFYChart(ticker,hist2y){
  const track=S.get('nextfy_track_'+ticker);
  const hist=S.get('nextfy_hist_'+ticker)||[];
  if(!(track&&track.entries.length)&&!hist.length)return;

  const histLabels=(hist2y?.timestamps||[]).map(d=>_tkDateStr(d)).filter(Boolean);
  const earliestDense=histLabels[0]||null;
  const nowLabel=histLabels[histLabels.length-1]||null;

  const pastEntries=hist.flatMap(h=>h.entries);
  const sparseLabels=pastEntries.map(e=>e.date).filter(d=>d&&(!earliestDense||d<earliestDense));

  const boundaryDate=track?.targetFYEnd||null;
  const futureLabel=(boundaryDate&&nowLabel&&boundaryDate>nowLabel)?boundaryDate:null;
  const boundaryDateLabel=futureLabel?new Date(futureLabel+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):null;
  let futureLabels=[];
  if(futureLabel&&nowLabel){
    const start=new Date(nowLabel+'T12:00:00Z'),end=new Date(futureLabel+'T12:00:00Z');
    const totalDays=Math.round((end-start)/86400000);
    for(let d=1;d<=totalDays;d++)futureLabels.push(_tkDateStr(new Date(start.getTime()+d*86400000)));
  }

  const labels=[...new Set([...sparseLabels,...histLabels,...futureLabels])].sort();
  const nowIdx=nowLabel?labels.indexOf(nowLabel):-1;
  const futureIdx=futureLabel?labels.indexOf(futureLabel):-1;

  const denseByLabel={};histLabels.forEach((d,i)=>{denseByLabel[d]=hist2y.closes[i];});
  const sparsePriceByLabel={};pastEntries.forEach(e=>{if(e.date)sparsePriceByLabel[e.date]=e.price;});
  const priceSeries=labels.map(d=>denseByLabel[d]??sparsePriceByLabel[d]??null);
  const nowPriceValue=nowIdx>=0?priceSeries[nowIdx]:null;

  // See the Multiple History chart's matching comment -- same fallback,
  // same reasoning, using this chart's own field name.
  const currentEps=(()=>{
    const entries=track?.entries;
    if(!entries?.length)return null;
    for(let i=entries.length-1;i>=0;i--){
      if(entries[i].nextFYEps>0)return entries[i].nextFYEps;
    }
    return null;
  })();
  const currentMultiple=(nowPriceValue!=null&&currentEps>0)?nowPriceValue/currentEps:null;
  const sliderApplicable=futureIdx>nowIdx&&nowIdx>=0&&currentEps>0&&currentMultiple>0;
  const defaultSliderVal=sliderApplicable?Math.round(currentMultiple*2)/2:null;
  const defaultTargetPrice=sliderApplicable?defaultSliderVal*currentEps:null;

  if(nowIdx>=0){
    if(sliderApplicable){
      for(let i=nowIdx+1;i<labels.length;i++){
        const t=(i-nowIdx)/(futureIdx-nowIdx);
        priceSeries[i]=nowPriceValue+t*(defaultTargetPrice-nowPriceValue);
      }
    }else{
      const flatPrice=priceSeries[nowIdx];
      for(let i=nowIdx+1;i<labels.length;i++)priceSeries[i]=flatPrice;
    }
  }
  const priceByLabel={};labels.forEach((d,i)=>{priceByLabel[d]=priceSeries[i];});

  // Single basis throughout (no realized/estimate merge -- everything here,
  // past years included, is an archived next-FY ESTIMATE from when it was
  // current, not a realized actual).
  const allSteps=[
    ...pastEntries.filter(e=>e.multiple>0).map(e=>({date:e.date,eps:e.nextFYEps})),
    ...(track?.entries||[]).filter(e=>e.multiple>0).map(e=>({date:e.date,eps:e.nextFYEps}))
  ];
  const multSeries=_mhPiecewiseMultiple(allSteps,labels,priceByLabel);
  if(nowIdx>=0){
    if(sliderApplicable){
      for(let i=nowIdx+1;i<labels.length;i++)multSeries[i]=priceSeries[i]/currentEps;
    }else{
      const flatMult=multSeries[nowIdx];
      for(let i=nowIdx+1;i<labels.length;i++)multSeries[i]=flatMult;
    }
  }

  const yearEndAnchorDates=new Set(hist.map(h=>h.entries[h.entries.length-1]?.date).filter(Boolean));
  const multPointRadius=labels.map((d,i)=>yearEndAnchorDates.has(d)?4:(i===futureIdx?3:0));
  const multPointColor=labels.map((d,i)=>yearEndAnchorDates.has(d)?'rgba(0,212,170,1)':(i===futureIdx?'rgba(139,143,168,0.9)':'rgba(0,212,170,1)'));
  multSeries.forEach((v,i)=>{
    if(v==null||multPointRadius[i]>0)return;
    const prevNull=i===0||multSeries[i-1]==null;
    const nextNull=i===multSeries.length-1||multSeries[i+1]==null;
    if(prevNull&&nextNull)multPointRadius[i]=3;
  });

  const debugEl=document.getElementById('nextfy-debug');
  if(debugEl){
    const snap=S.get('snap_'+ticker);
    debugEl.textContent='RAW STATE (for debugging):\n'
      +'snap.tsEpoch: '+(snap?.tsEpoch?new Date(snap.tsEpoch).toISOString():'null')+'\n'
      +'snap.peForward (Yahoo\'s own figure, for cross-check): '+snap?.peForward+'\n'
      +'nextfy_track_'+ticker+': '+JSON.stringify(track)+'\n'
      +'nextfy_hist_'+ticker+' ('+hist.length+' archived years): '+JSON.stringify(hist)+'\n'
      +'boundaryDate used: '+JSON.stringify(boundaryDate);
  }

  const sliderEl=document.getElementById('nextfy-slider-container');
  if(sliderEl){
    if(sliderApplicable){
      sliderEl.innerHTML=
        '<div style="font-family:var(--mono);font-size:10px;color:var(--text2);margin-bottom:6px">Drag to see the price at a different multiple -- next-FY earnings estimate stays fixed.</div>'
        +'<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px">'
        +'<span style="font-family:var(--mono);font-size:10px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">What-if: multiple at fiscal year-end ('+boundaryDateLabel+')</span>'
        +'<span id="nextfy-slider-label" style="font-family:var(--mono);font-size:11px;color:var(--accent);font-weight:600">'+defaultSliderVal.toFixed(1)+'x &rarr; $'+defaultTargetPrice.toFixed(2)+'</span>'
        +'</div>'
        +'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:4px">Next-FY EPS (est.), held constant: $'+currentEps.toFixed(2)+'</div>'
        +'<input type="range" id="nextfy-mult-slider" min="'+(Math.max(0.5,Math.round(currentMultiple*0.5*2)/2))+'" max="'+(Math.round(currentMultiple*1.5*2)/2)+'" step="0.5" value="'+defaultSliderVal+'" style="width:100%" oninput="_nextFYOnSliderInput(&quot;'+ticker+'&quot;)">';
    }else{
      sliderEl.innerHTML='';
    }
  }
  window._nextfySliderState=sliderApplicable?{
    ticker,nowIdx,futureIdx,currentEps,
    basePriceSeries:priceSeries.slice(),
    sliderVal:defaultSliderVal,targetPrice:defaultTargetPrice
  }:null;

  const priceCtx=document.getElementById('nextfy-price-chart')?.getContext('2d');
  const multCtx=document.getElementById('nextfy-mult-chart')?.getContext('2d');
  if(!priceCtx||!multCtx)return;
  if(window._nextfyPriceChart)window._nextfyPriceChart.destroy();
  if(window._nextfyMultChart)window._nextfyMultChart.destroy();

  const dispLabels=labels.map(d=>{const dt=new Date(d);return dt.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'2-digit'});});
  // (boundaryDateLabel computed earlier, alongside boundaryDate/futureLabel)

  const _nextfyNowLinePlugin={
    id:'nextfyNowLine',
    afterDraw(chart){
      if(nowIdx<0)return;
      const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
      const xPx=xs.getPixelForValue(nowIdx);
      c.save();
      c.setLineDash([3,3]);c.lineWidth=1;c.strokeStyle='rgba(139,143,168,0.35)';
      c.beginPath();c.moveTo(xPx,ys.top);c.lineTo(xPx,ys.bottom);c.stroke();
      c.setLineDash([]);
      c.font='8px DM Mono,monospace';c.fillStyle='rgba(139,143,168,0.6)';
      if(xs.right-xPx<24){c.textAlign='right';c.fillText('now',xPx-4,ys.top+9);}
      else{c.textAlign='left';c.fillText('now',xPx+3,ys.top+9);}
      // Boundary-date marker at the fiscal year-end, mirroring "now" on
      // the opposite end -- states explicitly which date the right edge
      // represents, rather than leaving it to auto-generated axis ticks.
      if(boundaryDateLabel){
        const bxPx=xs.getPixelForValue(futureIdx);
        c.setLineDash([3,3]);c.strokeStyle='rgba(139,143,168,0.35)';
        c.beginPath();c.moveTo(bxPx,ys.top);c.lineTo(bxPx,ys.bottom);c.stroke();
        c.setLineDash([]);
        c.textAlign='right';
        c.fillText(boundaryDateLabel,bxPx-4,ys.top+38);
      }
      c.restore();
    }
  };
  const _dashPastNow=ctx=>(nowIdx>=0&&ctx.p0DataIndex>=nowIdx)?[4,3]:undefined;

  function _nextfyTargetLabelPlugin(getPointValue,formatText){
    return{id:'nextfyTargetLabel',afterDraw(chart){
      const state=window._nextfySliderState;
      if(!state||state.futureIdx<0)return;
      const pointVal=getPointValue(state);
      if(pointVal==null)return;
      const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
      const xPx=xs.getPixelForValue(state.futureIdx);
      const yPoint=ys.getPixelForValue(pointVal);
      const text=formatText(state);
      c.save();
      c.font='bold 10px DM Mono,monospace';
      const textW=c.measureText(text).width;
      const labelY=ys.top+14;
      const labelX=xs.right-textW-8;
      c.setLineDash([2,2]);c.strokeStyle='rgba(139,143,168,0.4)';c.lineWidth=1;
      c.beginPath();c.moveTo(xPx,yPoint);c.lineTo(labelX+textW/2,labelY+8);c.stroke();
      c.setLineDash([]);
      c.fillStyle='rgba(139,143,168,0.95)';
      c.beginPath();c.arc(xPx,yPoint,3,0,Math.PI*2);c.fill();
      c.fillRect(labelX-4,labelY-3,textW+8,15);
      c.fillStyle='#0a0b0f';c.textAlign='left';
      c.fillText(text,labelX,labelY+8);
      c.restore();
    }};
  }
  const _nextfyPriceTargetPlugin=_nextfyTargetLabelPlugin(s=>s.targetPrice,s=>'$'+s.targetPrice.toFixed(2));
  const _nextfyMultTargetPlugin=_nextfyTargetLabelPlugin(s=>s.sliderVal,s=>s.sliderVal.toFixed(1)+'x');

  window._nextfyPriceChart=new Chart(priceCtx,{
    type:'line',
    data:{labels:dispLabels,datasets:[{label:'Price',data:priceSeries,borderColor:'rgba(79,195,247,0.9)',borderWidth:1.5,pointRadius:labels.map((d,i)=>i===futureIdx?3:0),pointBackgroundColor:'rgba(79,195,247,0.9)',spanGaps:false,tension:0.1,segment:{borderDash:_dashPastNow}}]},
    options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>'$'+c.parsed.y?.toFixed(2)+(c.dataIndex===futureIdx?' (projected)':'')}}},
      scales:{x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{ticks:{color:'#555870',font:{size:8},callback:v=>'$'+v},grid:{color:'#2a2e38'}}}},
    plugins:sliderApplicable?[_nextfyNowLinePlugin,_nextfyPriceTargetPlugin]:[_nextfyNowLinePlugin]
  });
  window._nextfyMultChart=new Chart(multCtx,{
    type:'line',
    data:{labels:dispLabels,datasets:[
      {label:'P/E',data:multSeries,borderColor:'rgba(0,212,170,0.9)',borderWidth:1.5,pointRadius:multPointRadius,pointBackgroundColor:multPointColor,spanGaps:false,tension:0,segment:{borderDash:_dashPastNow}}
    ]},
    options:{responsive:true,maintainAspectRatio:false,interaction:{mode:'index',intersect:false},
      plugins:{legend:{display:false},tooltip:{callbacks:{label:c=>'P/E: '+c.parsed.y?.toFixed(2)+'x'+(c.dataIndex===futureIdx?' (projected)':yearEndAnchorDates.has(labels[c.dataIndex])?' (archived FY)':'')}}},
      scales:{x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{ticks:{color:'#555870',font:{size:8},callback:v=>(Math.round(v*100)/100)+'x'},grid:{color:'#2a2e38'}}}},
    plugins:sliderApplicable?[_nextfyNowLinePlugin,_nextfyMultTargetPlugin]:[_nextfyNowLinePlugin]
  });
}

function _nextFYOnSliderInput(ticker){
  const state=window._nextfySliderState;
  const slider=document.getElementById('nextfy-mult-slider');
  const priceChart=window._nextfyPriceChart,multChart=window._nextfyMultChart;
  if(!state||state.ticker!==ticker||!slider||!priceChart||!multChart)return;
  const{nowIdx,futureIdx,currentEps,basePriceSeries}=state;
  if(nowIdx<0||futureIdx<=nowIdx||currentEps==null)return;
  const sliderVal=Math.round(parseFloat(slider.value)*2)/2;
  const nowPrice=basePriceSeries[nowIdx];
  const targetPrice=sliderVal*currentEps;
  const priceData=priceChart.data.datasets[0].data;
  const multData=multChart.data.datasets[0].data;
  for(let i=nowIdx;i<=futureIdx;i++){
    const t=(i-nowIdx)/(futureIdx-nowIdx);
    const p=nowPrice+t*(targetPrice-nowPrice);
    priceData[i]=p;
    multData[i]=p/currentEps;
  }
  state.sliderVal=sliderVal;state.targetPrice=targetPrice;
  const label=document.getElementById('nextfy-slider-label');
  if(label)label.textContent=sliderVal.toFixed(1)+'x \u2192 $'+targetPrice.toFixed(2);
  priceChart.update('none');
  multChart.update('none');
}

function buildUpgradeTable(upgrades){
  if(!upgrades||!upgrades.length)return'';
  const actionColor=a=>a==='upgrade'||a==='init'?'var(--green)':a==='downgrade'?'var(--red)':'var(--text3)';
  const actionLabel=a=>a==='upgrade'?'Upgrade':a==='downgrade'?'Downgrade':a==='init'?'Initiate':'Reiterate';
  const rows=upgrades.map(u=>{
    const date=u.gradeDate?u.gradeDate.slice(0,10):'';
    const from=u.fromGrade||'';
    const to=u.toGrade||'';
    const grade=from&&to?from+' → '+to:to||from;
    const color=actionColor(u.action||'');
    return '<tr>'
      +'<td style="color:var(--text3)">'+date+'</td>'
      +'<td style="color:var(--text)">'+( u.company||'')+'</td>'
      +'<td style="color:'+color+';font-weight:500">'+actionLabel(u.action||'')+'</td>'
      +'<td style="color:var(--text2)">'+grade+'</td>'
      +'</tr>';
  }).join('');
  return '<div class="card"><div class="card-title"><span class="dot" style="background:var(--accent3)"></span>Recent Analyst Actions (90 days)</div>'
    +'<div class="options-table-wrap"><table class="options-table">'
    +'<thead><tr><th style="text-align:left">Date</th><th style="text-align:left">Firm</th><th style="text-align:left">Action</th><th style="text-align:left">Grade</th></tr></thead>'
    +'<tbody>'+rows+'</tbody></table></div></div>';
}

// State for the Gap Fill box overlay on the BB chart -- persisted, off by
// default (unlike the Relative Performance chart's earnings toggle, which
// is on by default). Requires an explicit opt-in via the Gaps button.
function getGapOverlayToggle(){return S.get('bb_gap_overlay')==='on';}
function toggleGapOverlay(){
  const newVal=!getGapOverlayToggle();
  S.set('bb_gap_overlay',newVal?'on':'off');
  const btn=document.getElementById('bb-gap-toggle-btn');
  if(btn)btn.style.opacity=newVal?'1':'0.4';
  // Reuse the existing span-redraw path rather than duplicating the BB-data
  // recompute logic -- toggleBBSpan already re-fetches hist2y and calls
  // renderBBChart, which is all a toggle-only change needs to trigger.
  toggleBBSpan(currentBBSpan||'6m');
}

// Single source of truth mapping each BB-toggle span to its trading-day
// count -- shared by all four charts below it (BB, RSI, Volume, HVR) so
// adding a future span only means adding one entry here. null means "use
// everything available" (the 2Y case).
const BB_SPAN_DAYS={'1m':21,'3m':63,'6m':126,'1y':252,'2y':null};

// Bollinger Bands need a 20-day lookback (19 days before the first day
// shown) to compute a valid SMA/band. For any span narrower than the full
// 2-year cache, that lookback is borrowed from just outside the display
// window -- computed there, never shown there -- so every visible day
// gets a real band instead of the first ~19 showing blank. displaySliceN
// null means "2Y" (the full cache): there's nothing left just outside
// that window to borrow from, so a residual ~19-day gap there (under 4%
// of a 2-year view) is a genuine boundary of available data, not
// something this buffer can paper over.
//
// Preserves an existing quirk rather than silently changing it: sma20/
// upper/lower are computed on null-FILTERED closes, while the returned
// closes/timestamps stay unfiltered (matching the length relationship the
// original inline computation already had) -- if a mid-window null close
// ever occurs, the indicator arrays could end up shorter than
// closes/timestamps. Rare in practice; not something this fix introduces
// or was asked to change.
function _computeBBData(h2,displaySliceN){
  const total=h2.closes.length;
  const dispN=displaySliceN==null?total:Math.min(displaySliceN,total);
  const bufN=displaySliceN==null?total:Math.min(dispN+19,total);
  const startIdx=total-bufN;
  const bufferedCloses=h2.closes.slice(startIdx);
  const bufferedTimestamps=h2.timestamps.slice(startIdx).map(d=>new Date(typeof d==='number'?d*1000:d));
  const filteredCloses=bufferedCloses.filter(c=>c!==null);
  const sma20=filteredCloses.map((_,i)=>i<19?null:avg(filteredCloses.slice(i-19,i+1)));
  const stdDevArr=filteredCloses.map((_,i)=>{if(i<19)return null;const sl=filteredCloses.slice(i-19,i+1);const m=avg(sl);return Math.sqrt(sl.reduce((s,v)=>s+(v-m)**2,0)/20);});
  const upper=sma20.map((m,i)=>m?m+2*stdDevArr[i]:null);
  const lower=sma20.map((m,i)=>m?m-2*stdDevArr[i]:null);
  const trim=bufN-dispN; // buffer-only days to drop from the front before returning
  return{
    timestamps:bufferedTimestamps.slice(trim),
    closes:bufferedCloses.slice(trim),
    sma20:sma20.slice(trim),
    upper:upper.slice(trim),
    lower:lower.slice(trim),
    // Untrimmed -- RSI (14-day lookback, comfortably covered by the same
    // 19-day buffer) is computed from this in renderBBChart, not from the
    // display-only closes above, for the identical reason.
    bufferedCloses
  };
}

function toggleBBSpan(span){
  currentBBSpan=span; // persist selected span globally
  ['1m','3m','6m','1y','2y'].forEach(s=>{
    const btn=document.getElementById('bb-btn-'+s);
    if(btn)btn.style.opacity=s===span?'1':'0.4';
  });
  const t=document.getElementById('ticker-select').value;
  if(!t)return;
  const h2=S.get('hist2y_'+t);
  if(!h2){toast('History not cached -- run full refresh',2500);return;}
  const sliceN=BB_SPAN_DAYS[span]??h2.timestamps.length;
  const h={
    timestamps:h2.timestamps.slice(-sliceN).map(d=>new Date(typeof d==='number'?d*1000:d)),
    closes:h2.closes.slice(-sliceN),
    volumes:(h2.volumes||[]).slice(-sliceN)
  };
  // Buffered BB computation -- see _computeBBData above for why this reads
  // from the full h2 cache (BB_SPAN_DAYS[span], which is null for 2Y) and
  // not from the already-truncated `h` built above (h is still built and
  // used for the price/volume line beneath the bands, which doesn't need
  // a lookback buffer the same way).
  const bbData=_computeBBData(h2,BB_SPAN_DAYS[span]);
  if(bbData)renderBBChart(bbData,{closes:bbData.bufferedCloses});
  // Re-render volume chart for new span
  const _vt=currentTicker;
  // _vt and t are normally the same ticker (both driven by the same
  // selection), so reuse the blob we already read above instead of
  // re-fetching and re-parsing the same hist2y_ JSON a second time.
  // Falls back to a fresh read if they ever differ, so behavior is
  // unchanged either way.
  const _vh2=(_vt===t)?h2:S.get('hist2y_'+_vt);
  const _vh2y=_vh2?{timestamps:_vh2.timestamps,closes:_vh2.closes,volumes:_vh2.volumes||null}:null;
  let _vh6m=null,_vh1y=null;
  if(_vh2){
    const _vts=_vh2.timestamps;const _vcl=_vh2.closes;const _vvl=_vh2.volumes||[];
    _vh6m={timestamps:_vts.slice(-126).map(d=>new Date(typeof d==='number'?d*1000:d)),closes:_vcl.slice(-126),volumes:_vvl.slice(-126)};
    _vh1y={timestamps:_vts.slice(-252).map(d=>new Date(d*1000)),closes:_vcl.slice(-252),volumes:_vvl.slice(-252)};
  }
  const _vSnap=S.get('snap_'+_vt);const _avg20=_vSnap?.avgVol20||null;
  renderVolChart(_vh6m,_vh1y,_vh2y,span,_avg20);
  renderHVRChart(_vt,span,_vh2);
}

function buildR40Tile(snap){
  // Prefer Yahoo financialData fields -- clean decimals, no normalization needed.
  // Fall back to Finnhub fields with normalization if Yahoo not yet cached.
  const hasYahoo=snap.revenueGrowthYahoo!=null&&(snap.fcfMarginYahoo!=null||snap.operatingMarginsYahoo!=null);

  let growthPct,marginPct,marginLabel;

  if(hasYahoo){
    // Yahoo: all fields are clean decimals (0.09 = 9%, 0.15 = 15%)
    growthPct=(snap.revenueGrowthYahoo*100).toFixed(1);
    const margin=snap.fcfMarginYahoo??snap.operatingMarginsYahoo;
    marginPct=(margin*100).toFixed(1);
    marginLabel=snap.fcfMarginYahoo!=null?'FCF':'Operating';
  }else{
    // Finnhub fallback with normalization
    const revGrowth=snap.revenueGrowthTTM;
    const margin=snap.fcfMargin||snap.operatingMargin;
    if(revGrowth===null||revGrowth===undefined||margin===null||margin===undefined)return'';
    let marginNorm=margin;
    if(Math.abs(marginNorm)>200)marginNorm=marginNorm/100;
    else if(Math.abs(marginNorm)<=1&&marginNorm!==0)marginNorm=marginNorm*100;
    marginNorm=Math.max(-100,Math.min(100,marginNorm));
    let growthNorm=revGrowth;
    if(Math.abs(growthNorm)>200)growthNorm=growthNorm/100;
    else if(Math.abs(growthNorm)<=2&&growthNorm!==0)growthNorm=growthNorm*100;
    growthNorm=Math.max(-100,Math.min(500,growthNorm));
    growthPct=growthNorm.toFixed(1);
    marginPct=marginNorm.toFixed(1);
    marginLabel=snap.fcfMargin?'FCF':'Operating';
  }

  if(growthPct===undefined||marginPct===undefined)return'';
  const score=parseFloat(growthPct)+parseFloat(marginPct);
  const scoreStr=score.toFixed(1);
  const scoreColor=score>=40?'var(--green)':score>=20?'var(--warn)':'var(--red)';
  const scoreLabel=score>=40?'Healthy (above 40)':score>=20?'Below threshold (20-40)':'Weak (below 20)';
  const src=hasYahoo?'Yahoo':'Finnhub';
  return '<div class="metric-tile" style="grid-column:span 2">'
    +'<div class="metric-label">Rule of 40 (software/SaaS)</div>'
    +'<div style="display:flex;align-items:baseline;gap:8px;margin-top:4px">'
    +'<div style="font-family:var(--mono);font-size:22px;font-weight:600;color:'+scoreColor+'">'+scoreStr+'</div>'
    +'<div style="font-family:var(--mono);font-size:11px;color:'+scoreColor+'">'+scoreLabel+'</div>'
    +'</div>'
    +'<div class="metric-sub" style="margin-top:4px">Revenue growth '+growthPct+'% + '+marginLabel+' margin '+marginPct+'% = '+scoreStr+' ('+src+').'
    +' Applies primarily to software and SaaS companies. Score above 40 indicates healthy growth-profitability balance.</div>'
    +'</div>';
}

function fmtVol(v){if(v==null)return'N/A';if(v>=1e9)return(v/1e9).toFixed(2)+'B';if(v>=1e6)return(v/1e6).toFixed(2)+'M';if(v>=1e3)return(v/1e3).toFixed(0)+'K';return v.toFixed(0);}

// Compute 52W high and low with dates from Yahoo hist2y_ cache.
// Returns {high, highDate, low, lowDate} or null if insufficient data.
// Uses unadjusted closes (not adjcloses) to match market convention.
function _compute52W(ticker,preloadedHist2y){
  try{
    const h=preloadedHist2y||S.get('hist2y_'+ticker);
    if(!h||!h.closes||!h.timestamps||h.closes.length<2)return null;
    // Slice to last 252 trading days (~1 year)
    const n=Math.min(252,h.closes.length);
    const closes=h.closes.slice(-n);
    const timestamps=h.timestamps.slice(-n);
    let hiIdx=0,loIdx=0;
    for(let i=1;i<closes.length;i++){
      if(closes[i]!=null&&(closes[hiIdx]==null||closes[i]>closes[hiIdx]))hiIdx=i;
      if(closes[i]!=null&&(closes[loIdx]==null||closes[i]<closes[loIdx]))loIdx=i;
    }
    if(closes[hiIdx]==null||closes[loIdx]==null)return null;
    const toDate=ts=>{
      const d=new Date(typeof ts==='number'?ts*1000:ts);
      return d.toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
    };
    return{
      high:closes[hiIdx],
      highDate:toDate(timestamps[hiIdx]),
      low:closes[loIdx],
      lowDate:toDate(timestamps[loIdx])
    };
  }catch{return null;}
}

// Single shared note per ticker -- same storage key, same modal, same
// 200-char limit as the Watchlist page's note feature (_openNoteModal etc.
// in watchlist.js). Unlike the Watchlist card (which only shows a note once
// one exists, collapsed by default, editing via a separate "..." menu),
// this always shows an affordance -- "+ Add note" when empty, the full note
// text (never truncated) when one exists -- and tapping either opens the
// same edit modal directly.
// ── RSI transition card ───────────────────────────────────────────────────
// Assesses one direction's backtest block (entry or exit) for narrative
// purposes: which way it leans across the three windows, which window shows
// the strongest signal, and how many episodes it's based on.
function _rsiAssessBlock(block){
  if(!block)return null;
  const excesses=RSI_BACKTEST_WINDOWS.map(n=>block.windows[n]?.excess).filter(v=>v!=null);
  if(!excesses.length)return null;
  const posCount=excesses.filter(v=>v>0).length;
  const lean=posCount===excesses.length?'positive':posCount===0?'negative':'mixed';
  let strongestN=null,strongestExcess=null;
  RSI_BACKTEST_WINDOWS.forEach(n=>{
    const w=block.windows[n];
    if(w&&w.excess!=null&&(strongestExcess==null||Math.abs(w.excess)>Math.abs(strongestExcess))){
      strongestN=n;strongestExcess=w.excess;
    }
  });
  return{lean,strongestN,strongestExcess,occurrences:block.occurrences};
}

function _rsiConfidenceLabel(occurrences){
  if(occurrences<6)return'a thin sample';
  if(occurrences<10)return'a modest sample';
  return'a reasonably substantial sample for a single stock';
}

// Rule-based synthesis, not a deep language model -- mechanically combines
// three real signals (sign consistency across windows, which window is
// strongest, and sample size) into plain-language sentences. Confident
// where the data supports it, hedged where the sample is thin, never
// overstating what a handful of episodes can actually tell you.
function _rsiNarrativeText(ticker,trans,result){
  const zoneLabel=trans.zone; // 'oversold' | 'overbought'
  const primaryKey=trans.zone+(trans.phase==='in'?'Enter':'Exit');
  const secondaryKey=trans.zone+(trans.phase==='in'?'Exit':'Enter');
  const primary=_rsiAssessBlock(result[primaryKey]);
  const secondary=_rsiAssessBlock(result[secondaryKey]);

  const sentences=[];

  if(trans.phase==='in'){
    sentences.push(`${ticker} has been ${zoneLabel} for ${trans.days} day${trans.days!==1?'s':''} (RSI ${trans.rsi.toFixed(1)}).`);
  }else{
    sentences.push(`${ticker} left ${zoneLabel} territory ${trans.days} day${trans.days!==1?'s':''} ago (RSI now ${trans.rsi.toFixed(1)}).`);
  }

  if(primary){
    const dir=primary.lean==='positive'?'shown a tendency to gain':primary.lean==='negative'?'shown a tendency to lose ground':'shown no consistent direction';
    const afterWhat=trans.phase==='in'?'after entering '+zoneLabel:'after leaving '+zoneLabel;
    sentences.push(`Historically, ${afterWhat}, this stock has ${dir}, strongest in the ${primary.strongestN}-day window (exc ${primary.strongestExcess>=0?'+':''}${primary.strongestExcess.toFixed(1)}%).`);
  }else{
    sentences.push(`Not enough historical ${trans.phase==='in'?'entries':'exits'} to assess this specific pattern yet.`);
  }

  if(secondary){
    const dir2=secondary.lean;
    const framing=trans.phase==='in'
      ?`Should the current condition resolve, this stock's history after past exits has leaned ${dir2}`
      :`For context, this stock's history after entering ${zoneLabel} (before resolution) has leaned ${dir2}`;
    sentences.push(`${framing} (${secondary.strongestN}-day exc ${secondary.strongestExcess>=0?'+':''}${secondary.strongestExcess.toFixed(1)}%).`);
  }

  const baseOccurrences=primary?.occurrences??0;
  sentences.push(`Based on ${baseOccurrences} prior episode${baseOccurrences!==1?'s':''} -- ${_rsiConfidenceLabel(baseOccurrences)}; treat this as directional, not predictive.`);

  return sentences.join(' ');
}

function _rsiTransitionCardHtml(ticker,preloadedHist2y){
  const trans=_getRSIRecentTransition(ticker,preloadedHist2y);
  if(!trans){
    const h2=preloadedHist2y||S.get('hist2y_'+ticker);
    const rsi=h2?.closes?.length>=80?computeRSI(h2.closes,14):null;
    // rsi.length (now always h2.closes.length when rsi is non-null) no
    // longer signals whether the LAST position specifically has a real
    // value -- computeRSI can now return internal/trailing nulls for a
    // gap or an unsettled latest bar. Search backward for the actual
    // last non-null entry, same fix as _getRSIRecentTransition.
    let lastRSI=null;
    if(rsi){for(let i=rsi.length-1;i>=0;i--){if(rsi[i]!=null){lastRSI=rsi[i];break;}}}
    const rsiStr=lastRSI!=null?lastRSI.toFixed(0):'--';
    return`<div class="card"><div style="font-family:var(--mono);font-size:11px;color:var(--text3)">RSI: ${rsiStr} (neutral) -- no recent oversold/overbought signal</div></div>`;
  }

  const result=_computeRSIBacktestForTicker(ticker);
  if(!result){
    return`<div class="card"><div style="font-family:var(--mono);font-size:11px;color:var(--text3)">RSI: ${trans.rsi.toFixed(0)} -- not enough cached history to backtest yet</div></div>`;
  }

  const zoneLabel=trans.zone==='oversold'?'Oversold':'Overbought';
  const phaseLabel=trans.phase==='in'?zoneLabel:'Left '+zoneLabel;
  const color=trans.zone==='oversold'?'var(--green)':'var(--red)';
  const entryKey=trans.zone+'Enter',exitKey=trans.zone+'Exit';
  const narrative=_rsiNarrativeText(ticker,trans,result);

  return`<div class="card">
    <div class="card-title"><span class="dot" style="background:${color}"></span>RSI Signal</div>
    <div style="font-family:var(--mono);font-size:12px;font-weight:600;color:${color};margin-bottom:10px">${phaseLabel} -- ${trans.days} day${trans.days!==1?'s':''} (RSI ${trans.rsi.toFixed(1)})</div>
    ${_rsiBacktestDirectionHtml('After entering '+trans.zone,color,result[entryKey])}
    ${_rsiBacktestDirectionHtml('After leaving '+trans.zone,color,result[exitKey])}
    <div style="font-family:var(--mono);font-size:11px;color:var(--text2);line-height:1.5;margin-top:4px;padding-top:10px;border-top:1px solid var(--surface3)">${narrative}</div>
  </div>`;
}

// Ticker-page Gap Fill card -- shows the most recent qualifying gap (if
// any) plus a short history of prior gaps for this ticker. Mirrors
// _rsiTransitionCardHtml's shape: current/recent status first, supporting
// detail below.
function _gapFillCardHtml(ticker,preloadedHist2y){
  const result=_computeGapSummaryForTicker(ticker,preloadedHist2y);
  if(!result){
    return`<div class="card"><div style="font-family:var(--mono);font-size:11px;color:var(--text3)">Gap Fill: no cached price history with Open/High/Low yet -- run a refresh to populate.</div></div>`;
  }
  if(!result.totalGaps){
    return`<div class="card"><div style="font-family:var(--mono);font-size:11px;color:var(--text3)">Gap Fill: no gaps &ge;${GAP_SIZE_THRESHOLD_PCT}% found in the available history.</div></div>`;
  }

  const status=_getRecentGapStatus(ticker,preloadedHist2y);
  const hist2y=preloadedHist2y||S.get('hist2y_'+ticker);
  const filterMode=getGapListFilterMode();
  const allEventsDesc=[...result.events].reverse(); // most recent first
  const eventsDesc=filterMode==='open'?allEventsDesc.filter(e=>!e.filled):allEventsDesc;
  const listLabel=filterMode==='open'?`Open gaps (${eventsDesc.length})`:`All gaps (${result.totalGaps})`;
  const filterBtn=(mode,lbl)=>`<button class="btn btn-secondary" style="font-size:9px;padding:2px 6px;opacity:${filterMode===mode?'1':'0.4'}" onclick="setGapListFilterMode('${mode}')">${lbl}</button>`;

  let statusHtml='';
  if(status){
    const color=status.direction==='up'?'var(--green)':'var(--red)';
    const rangeStr=`$${Math.min(status.prevClose,status.open).toFixed(2)} \u2013 $${Math.max(status.prevClose,status.open).toFixed(2)}`;
    const label=status.status==='unfilled'
      ?`Open gap ${status.direction==='up'?'up':'down'} ${status.gapPct.toFixed(1)}% -- ${status.daysSince}d ago, not yet filled`
      :`Gap ${status.direction==='up'?'up':'down'} ${status.gapPct.toFixed(1)}% filled ${status.daysSince-status.daysToFill}d ago (took ${status.daysToFill}d)`;
    statusHtml=`<div style="font-family:var(--mono);font-size:12px;font-weight:600;color:${color}">${label}</div><div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:10px">${rangeStr}</div>`;
  }else{
    statusHtml=`<div style="font-family:var(--mono);font-size:11px;color:var(--text3);margin-bottom:10px">No recent gap activity (nothing unfilled or filled within the last ${GAP_RECENT_DAYS} trading days).</div>`;
  }

  return`<div class="card">
    <div class="card-title"><span class="dot" style="background:var(--accent2)"></span>Gap Fill</div>
    ${statusHtml}
    ${_gapFillDirectionHtml('Gap Up','var(--green)',result.up)}
    ${_gapFillDirectionHtml('Gap Down','var(--red)',result.down)}
    <div style="display:flex;justify-content:space-between;align-items:center;margin:10px 0 4px">
      <span style="font-family:var(--mono);font-size:10px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">${listLabel}</span>
      <div style="display:flex;gap:4px">${filterBtn('all','All')}${filterBtn('open','Open Only')}</div>
    </div>
    <div id="gap-fill-list-ticker" style="max-height:180px;overflow-y:auto;">${eventsDesc.length?eventsDesc.map(e=>_gapEventRowHtml(ticker,e,hist2y)).join(''):'<div style="font-family:var(--mono);font-size:10px;color:var(--text3);padding:6px 0">No open gaps right now.</div>'}</div>
  </div>`;
}

function _tickerNoteSectionHtml(ticker){
  const note=S.get('watchlist_note_'+ticker)||'';
  return `<div id="ticker-note-section" data-ticker="${ticker}" onclick="_openNoteModal('${ticker}')" style="cursor:pointer;background:var(--surface2);border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:10px;font-family:var(--mono);font-size:11px">`+
    (note?
      `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px"><span style="color:var(--text2);white-space:pre-wrap;word-break:break-word;flex:1">${_escHtml(note)}</span><span style="flex-shrink:0;color:var(--accent3);font-size:10px">Edit</span></div>`
    :
      `<span style="color:var(--text3)">+ Add note</span>`
    )+
  `</div>`;
}

// Targeted refresh after saving/clearing a note from the modal -- swaps in
// a freshly-rendered note section without a full ticker-page rebuild (which
// would redraw charts and lose scroll position for no reason). Safe no-op
// if the Ticker page isn't currently showing this ticker's note section
// (e.g. the modal was opened from Watchlist, or you've since navigated
// elsewhere).
// Targeted refresh after toggling the star from the Watchlist (or from this
// page itself) -- swaps in the star's current state without a full
// ticker-page rebuild. Safe no-op if the Ticker page isn't currently
// showing this ticker (e.g. the star was toggled from Watchlist for a
// different ticker than the one currently open here).
function _refreshTickerStarIcon(ticker){
  const el=document.getElementById('ticker-star-icon');
  if(!el||el.dataset.ticker!==ticker)return;
  el.innerHTML=_starIconHtml(ticker,15);
}

function _refreshTickerNoteSection(ticker){
  const el=document.getElementById('ticker-note-section');
  if(!el||el.dataset.ticker!==ticker)return;
  el.outerHTML=_tickerNoteSectionHtml(ticker);
}

function renderTickerContent(snap,hist,hist1y,news,recData,upgradesData,isLive,hist2y,hist2ySP,earningsHistory){
  if(isLive){_lastLiveRenderTicker=snap.ticker;_lastLiveRenderTime=Date.now();}
  const el=document.getElementById('ticker-content');
  const chgColor=snap.change>=0?'var(--green)':'var(--red)';const chgSign=snap.change>=0?'+':'';
  // Context bar (ticker in effect, pinned inside the sticky header): see
  // _renderContextBar in ui.js. Passing this render's snap means it never depends
  // on cache-write order; both fresh fetches and cache restores funnel through here.
  if(typeof _renderContextBar==='function')_renderContextBar(snap);
  const _tickerHasPositions=_getIncomePositionsForTicker(snap.ticker).length>0;
  let rsiStr='N/A',bbStr='',bbData=null;
  if(hist&&hist.closes&&hist.closes.length>20){
    const closes=hist.closes.filter(c=>c!==null);const rsi=computeRSI(closes);
    rsiStr=(rsi.length&&rsi[rsi.length-1]!=null)?rsi[rsi.length-1].toFixed(1):'N/A';
    // Buffered BB computation (see _computeBBData) -- reads the raw
    // hist2y_ cache directly by ticker rather than the hist2y parameter,
    // since that parameter can be total-return/adjclose-based when the
    // Relative Performance chart's TR toggle is on, which would silently
    // feed adjusted prices into a standard technical indicator that
    // should always use raw trading price. Falls back to the old
    // unbuffered computation (a real, if minor, ~19-day gap up front)
    // only if the raw cache isn't available for some reason.
    const _rawH2=S.get('hist2y_'+snap.ticker);
    if(_rawH2?.closes?.length){
      bbData=_computeBBData(_rawH2,BB_SPAN_DAYS[currentBBSpan||'6m']);
    }else{
      const sma20=closes.map((_,i)=>i<19?null:avg(closes.slice(i-19,i+1)));
      const std20=closes.map((_,i)=>i<19?null:stdDev(closes.slice(i-19,i+1)));
      const upper=sma20.map((s,i)=>s?s+2*std20[i]:null);const lower=sma20.map((s,i)=>s?s-2*std20[i]:null);
      bbData={timestamps:hist.timestamps,closes,sma20,upper,lower};
    }
    const last=bbData.closes.length-1;
    bbStr=`SMA20 $${bbData.sma20[last]?.toFixed(2)} | Upper $${bbData.upper[last]?.toFixed(2)} | Lower $${bbData.lower[last]?.toFixed(2)}`;
  }
  const rsiVal=parseFloat(rsiStr);
  const rsiColor=rsiVal>=70?'var(--red)':rsiVal<=30?'var(--green)':'var(--text)';
  const rsiLabel=rsiVal>=70?'Overbought -- consider covered calls':rsiVal<=30?'Oversold -- favorable for put selling':'Neutral';

  // ── Volume computation ────────────────────────────────────────────────────
  const _volMs=typeof getMarketState==='function'?getMarketState().state:'closed';
  const _volIsOpen=_volMs==='open';
  // During market hours, prefer hist1y's last entry for today's volume --
  // it accumulates throughout the day and is refreshed on every full refresh.
  // snap.intradayVolume is a fallback for when hist1y isn't available.
  let todayVol=null;
  if(hist1y?.volumes?.length){
    const _lastVol=hist1y.volumes[hist1y.volumes.length-1];
    if(_lastVol>0)todayVol=_lastVol;
  }
  if(!todayVol)todayVol=snap.intradayVolume||null;
  let avgVol20=null;
  if(hist1y?.volumes?.length>=21){
    const vols=hist1y.volumes.filter(v=>v>0);
    // Exclude last entry if market is open (partial day would skew the average)
    const sliceEnd=_volIsOpen?vols.length-1:vols.length;
    const slice=vols.slice(Math.max(0,sliceEnd-20),sliceEnd);
    if(slice.length>=10)avgVol20=slice.reduce((s,v)=>s+v,0)/slice.length;
  }
  const volRatio=todayVol&&avgVol20?todayVol/avgVol20:null;
  const volRatioLabel=volRatio==null?'':volRatio>=2?'🔥 Unusual':volRatio>=1.5?'🔥 High':volRatio>=1.2?'Elevated':'Normal';
  const volRatioColor=volRatio==null?'var(--text3)':volRatio>=2?'var(--red)':volRatio>=1.5?'rgba(255,165,2,1)':volRatio>=1.2?'var(--warn)':'var(--text2)';
  const earningsStr=_earningsStripHtml(snap);
  const _52wForIVR=_compute52W(snap.ticker,hist2y);
  const _w52h=_52wForIVR?.high??snap.week52High??null;
  const _w52l=_52wForIVR?.low??snap.week52Low??null;
  const ivrVal=computeIVR(snap.ticker,_w52h,_w52l,snap.price);
  const ivr=ivrInfo(ivrVal);
  // Persist IVR back to snap so watchlist/dashboard can read it without recomputing
  if(ivrVal!=null){snap.ivrVal=ivrVal;S.set('snap_'+snap.ticker,snap);}
  let impliedMoveStr='N/A',impliedMoveExpDate=null;
  try{const _near=_nearestExpEntryDated(snap.ticker);if(_near&&snap.price){const _atm=_atmStraddle(_near.entry,snap.price);if(_atm){impliedMoveStr=`+/-${(_atm.straddle/snap.price*100).toFixed(1)}% ($${_atm.straddle.toFixed(2)} straddle)`;impliedMoveExpDate=_near.date;}}}catch{}
  // Short interest: prefer Yahoo quoteSummary (reliable on free tier)
  // Fall back to Finnhub fields if Yahoo not yet fetched
  let shortStr='N/A (not reported)';
  if(snap.shortPctFloat!=null&&snap.shortPctFloat>0){
    shortStr=`${(snap.shortPctFloat*100).toFixed(2)}% of float`;
    if(snap.shortRatioYahoo)shortStr+=` (${snap.shortRatioYahoo.toFixed(1)}d to cover)`;
  }else if(snap.shortInterest&&snap.shortInterest>0){
    shortStr=`${(snap.shortInterest/1e6).toFixed(1)}M shares`;
    if(snap.shortRatio)shortStr+=` (${snap.shortRatio.toFixed(1)}d to cover)`;
  }else if(snap.shortInterestPct&&snap.shortInterestPct>0){
    shortStr=`${snap.shortInterestPct.toFixed(1)}% of float`;
  }
  // Analyst recommendation display
  let analystHtml='';
  if(recData){
    const total=(recData.strongBuy||0)+(recData.buy||0)+(recData.hold||0)+(recData.sell||0)+(recData.strongSell||0);
    const bullPct=total>0?Math.round(((recData.strongBuy||0)+(recData.buy||0))/total*100):0;
    const bearPct=total>0?Math.round(((recData.sell||0)+(recData.strongSell||0))/total*100):0;
    const holdPct=100-bullPct-bearPct;
    analystHtml=`<div class="metric-tile" style="grid-column:span 2">
      <div class="metric-label">Analyst Coverage</div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:4px">
        <div style="font-family:var(--mono);font-size:15px;font-weight:600;color:var(--accent)">${recData.strongBuy+recData.buy>recData.sell+recData.strongSell?'BUY':'HOLD'}</div>
        <div style="font-family:var(--mono);font-size:11px;color:var(--text3)">${total} analysts</div>
      </div>
      <div style="display:flex;height:6px;border-radius:3px;overflow:hidden;margin:6px 0;gap:1px">
        <div style="width:${bullPct}%;background:var(--green);border-radius:3px 0 0 3px"></div>
        <div style="width:${holdPct}%;background:var(--warn)"></div>
        <div style="width:${bearPct}%;background:var(--red);border-radius:0 3px 3px 0"></div>
      </div>
      <div style="font-family:var(--mono);font-size:10px;color:var(--text3)">
        Buy ${(recData.strongBuy||0)+(recData.buy||0)} &nbsp;|&nbsp; Hold ${recData.hold||0} &nbsp;|&nbsp; Sell ${(recData.sell||0)+(recData.strongSell||0)}
        (Strong Buy: ${recData.strongBuy||0}, Strong Sell: ${recData.strongSell||0})
      </div>
    </div>`;
  }
  el.innerHTML=`<div class="card">
    <div class="card-title" style="flex-wrap:wrap;row-gap:4px"><span class="dot"></span>${snap.ticker} -- ${snap.name} <span id="ticker-star-icon" data-ticker="${snap.ticker}" style="flex-shrink:0">${_starIconHtml(snap.ticker,15)}</span>${_distBadgeHtml(snap.ticker)}${_patternHeaderBadgeHtml(snap.ticker)}</div>
    ${tsChip(snap.ts,isLive,snap.tsEpoch)}
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px"><span style="font-family:var(--mono);font-size:28px;font-weight:500">$${snap.price?.toFixed(2)||'N/A'}</span>${_sparklineHtml(snap.ticker)}</div>
    <div style="font-family:var(--mono);font-size:13px;color:${chgColor};margin-bottom:6px">${chgSign}${snap.change?.toFixed(2)} (${chgSign}${snap.changePct?.toFixed(2)}%)</div>
    ${_extendedHoursHtml(snap)}
    ${_tickerHasPositions?`<div onclick="_openPositionsModal('${snap.ticker}')" style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:6px;background:var(--surface2);border:1px solid var(--border);cursor:pointer;font-family:var(--mono);font-size:11px;color:var(--accent);margin-bottom:8px"><span style="font-size:13px">&#x1F4CB;</span>View Positions</div>`:''}
    ${_tickerNoteSectionHtml(snap.ticker)}
    <div class="metrics-grid">
      ${(()=>{const _52w=_compute52W(snap.ticker,hist2y);
        const hi=_52w?.high??snap.week52High;const hiDate=_52w?.highDate||null;
        const lo=_52w?.low??snap.week52Low;const loDate=_52w?.lowDate||null;
        const hiPct=hi&&snap.price?((snap.price-hi)/hi*100).toFixed(1):null;
        const loPct=lo&&snap.price?((snap.price-lo)/lo*100).toFixed(1):null;
        return`<div class="metric-tile"><div class="metric-label">52W High</div><div class="metric-value" style="font-size:13px">$${hi?.toFixed(2)||'N/A'}</div>${hiDate?`<div class="metric-sub">${hiDate}${hiPct?` · ${hiPct}% from high`:''}</div>`:hiPct?`<div class="metric-sub">${hiPct}% from high</div>`:''}</div>`+
        `<div class="metric-tile"><div class="metric-label">52W Low</div><div class="metric-value" style="font-size:13px">$${lo?.toFixed(2)||'N/A'}</div>${loDate?`<div class="metric-sub">${loDate}${loPct?` · +${loPct}% from low`:''}</div>`:loPct?`<div class="metric-sub">+${loPct}% from low</div>`:''}</div>`;
      })()}
      <div class="metric-tile"><div class="metric-label">${snap.totalAssets?'AUM':'Market Cap'}</div><div class="metric-value" style="font-size:12px">${fmtCap(snap.totalAssets||snap.marketCap||null)}</div></div>
      <div class="metric-tile"><div class="metric-label">Beta</div><div class="metric-value">${snap.beta?.toFixed(2)||'N/A'}</div></div>
      <div class="metric-tile"><div class="metric-label">P/E (TTM)</div><div class="metric-value">${snap.peRatio?.toFixed(1)||'N/A'}</div></div>
      <div class="metric-tile"><div class="metric-label">P/E (Forward)</div><div class="metric-value">${snap.peForward?.toFixed(1)||'N/A'}</div><div class="metric-sub">${snap.peRatio&&snap.peForward?(snap.peForward<snap.peRatio?'Earnings growth expected':'Earnings shrinkage expected'):'Estimated next 12m earnings'}</div></div>
      <div class="metric-tile" title="Yahoo's PEG here uses forward P/E (next 12mo estimate) divided by 5yr expected growth -- some other sites use trailing P/E instead, which can show a different PEG for the same stock"><div class="metric-label">PEG Ratio</div><div class="metric-value" style="color:${snap.pegRatio!=null?(snap.pegRatio<1?'var(--green)':snap.pegRatio<2?'var(--text)':'var(--red)'):'var(--text3)'}">${snap.pegRatio!=null?snap.pegRatio.toFixed(2):'N/A'}</div><div class="metric-sub">${snap.pegRatio!=null?(snap.pegRatio<1?'Undervalued vs growth':snap.pegRatio<2?'Fair value':snap.pegRatio<3?'Expensive':'Very expensive'):'Forward P/E divided by growth rate'}</div></div>
      <div class="metric-tile"><div class="metric-label">EV/EBITDA</div><div class="metric-value">${snap.evToEbitda!=null?snap.evToEbitda.toFixed(1)+'x':'N/A'}</div><div class="metric-sub">${snap.evToEbitda!=null?(snap.evToEbitda<10?'Low (value territory)':snap.evToEbitda<20?'Moderate':snap.evToEbitda<30?'Elevated':'High multiple'):'Enterprise value vs EBITDA'}</div></div>
      <div class="metric-tile"><div class="metric-label">EPS (TTM)</div><div class="metric-value" style="color:${snap.epsTTM>0?'var(--green)':snap.epsTTM<0?'var(--red)':'var(--text)'}">${snap.epsTTM!=null?'$'+snap.epsTTM.toFixed(2):'N/A'}</div><div class="metric-sub">${snap.epsTTM>0?'Profitable':snap.epsTTM<0?'Not profitable (TTM)':''}${snap.epsGrowth!=null?' | YoY '+(snap.epsGrowth>=0?'+':'')+(snap.epsGrowth*100).toFixed(1)+'%':''}</div></div>
      <div class="metric-tile"><div class="metric-label">Div Yield</div><div class="metric-value">${snap.dividendYield?snap.dividendYield.toFixed(2)+'%':'N/A'}</div></div>
      <div class="metric-tile"><div class="metric-label">RSI (14)</div><div class="metric-value" style="color:${rsiColor}">${rsiStr}</div><div class="metric-sub">${rsiLabel}</div></div>
      <div class="metric-tile"><div class="metric-label">Short Interest</div><div class="metric-value" style="font-size:11px">${shortStr}</div></div>

      ${buildR40Tile(snap)}
      ${analystHtml}
      <div class="metric-tile" style="grid-column:span 2">
        <div class="metric-label">Volume</div>
        <div style="display:flex;gap:16px;align-items:baseline;margin-top:4px;flex-wrap:wrap">
          <div>
            <div style="font-family:var(--mono);font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">Today</div>
            <div style="font-family:var(--mono);font-size:16px;font-weight:600;color:var(--text)">${fmtVol(todayVol)}</div>
          </div>
          <div>
            <div style="font-family:var(--mono);font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">20D Avg</div>
            <div style="font-family:var(--mono);font-size:16px;font-weight:600;color:var(--text2)">${fmtVol(avgVol20)}</div>
          </div>
          ${volRatio!=null?`<div>
            <div style="font-family:var(--mono);font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:0.5px">Ratio</div>
            <div style="font-family:var(--mono);font-size:16px;font-weight:700;color:${volRatioColor}">${volRatio.toFixed(2)}× <span style="font-size:11px">${volRatioLabel}</span></div>
          </div>`:''}
        </div>
        ${todayVol==null?'<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-top:4px">Refresh ticker to load today&#39;s volume</div>':''}
      </div>
      <div class="metric-tile" style="grid-column:span 2"><div class="metric-label">Volatility Rank (HVR)</div><div style="margin-top:4px">${ivr.badge||'N/A'}</div><div class="metric-sub" style="margin-top:4px;font-size:10px;line-height:1.4">${ivr.guidance}</div></div>
      ${impliedMoveStr!=='N/A'?`<div class="metric-tile" style="grid-column:span 2"><div class="metric-label">Implied Move (from options)</div><div class="metric-value" style="font-size:13px">${impliedMoveStr}</div><div class="metric-sub">ATM straddle-implied move (${impliedMoveExpDate?_expLabel(impliedMoveExpDate)+' expiration':'nearest cached expiration'}). Use to gauge how far OTM your strike should be.</div></div>`:''}
    </div>
    ${earningsStr}
  </div>
  ${hist?`<div class="card"><div class="card-title" style="display:flex;justify-content:space-between;align-items:center"><span><span class="dot"></span>Bollinger Bands + RSI + MACD + Volume + HVR</span><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${getGapOverlayToggle()?'1':'0.4'}" id="bb-gap-toggle-btn" onclick="toggleGapOverlay()">Gaps</button></div><div style="display:flex;gap:6px;margin-bottom:4px"><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${(currentBBSpan||'6m')==='1m'?'1':'0.4'}" id="bb-btn-1m" onclick="toggleBBSpan(\'1m\')">1M</button><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${(currentBBSpan||'6m')==='3m'?'1':'0.4'}" id="bb-btn-3m" onclick="toggleBBSpan(\'3m\')">3M</button><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${(currentBBSpan||'6m')==='6m'?'1':'0.4'}" id="bb-btn-6m" onclick="toggleBBSpan(\'6m\')">6M</button><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${(currentBBSpan||'6m')==='1y'?'1':'0.4'}" id="bb-btn-1y" onclick="toggleBBSpan(\'1y\')">1Y</button><button class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${(currentBBSpan||'6m')==='2y'?'1':'0.4'}" id="bb-btn-2y" onclick="toggleBBSpan(\'2y\')">2Y</button></div><div class="chart-wrap" style="height:180px"><canvas id="bb-chart"></canvas></div><div class="chart-wrap" style="height:90px"><canvas id="rsi-chart"></canvas></div><div class="chart-wrap" style="height:90px;margin-top:4px"><canvas id="macd-chart"></canvas></div><div id="macd-status" style="font-family:var(--mono);font-size:10px;color:var(--text2);margin-top:2px;margin-bottom:4px"></div><div class="chart-wrap" style="height:70px;margin-top:4px"><canvas id="vol-chart"></canvas></div><div class="chart-wrap" style="height:60px;margin-top:4px"><canvas id="hvr-chart"></canvas></div><div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-top:6px">${bbStr}</div><div class="commentary" style="margin-top:10px">Bollinger Bands: upper band touch = statistically extended, overbought. Lower band touch = oversold. Narrow bands signal compressed volatility.

RSI (14): below 30 (green shading) = oversold, favorable for puts. Above 70 (red shading) = overbought, favorable for covered calls.

MACD (12/26/9): line above zero = bullish bias, below = bearish. Line crossing above its signal = momentum shift up, below = down. Histogram (the gap between them) growing = momentum strengthening, shrinking = fading. Most reliable when the stock is actually trending -- prone to false crossovers in choppy, sideways conditions.

Volume: green bars = up days, yellow bars = 20-day average. Spikes on breakouts confirm momentum; low volume on moves suggests weak conviction.

HVR (Historical Volatility Rank): where current 30-day realized volatility sits relative to its 1-year range. High HVR = elevated volatility, richer option premiums. Low HVR = compressed volatility, thinner premiums.</div></div>`:''}
  ${_rsiTransitionCardHtml(snap.ticker,hist2y)}
  ${_gapFillCardHtml(snap.ticker,hist2y)}
  ${_patternsCardHtml(snap.ticker)}
  ${(hist2y&&hist2ySP)?renderRelPerfCard(snap.ticker,hist2y,hist2ySP,earningsHistory):''}  ${hist1y?`<div class="card"><div class="card-title"><span class="dot" style="background:teal"></span>Volume Profile -- Support / Resistance (1Y)</div><div class="chart-wrap" style="height:300px"><canvas id="vp-chart"></canvas></div><div id="vp-analysis"></div></div>`:''}
  <div class="card"><div class="card-title"><span class="dot" style="background:var(--accent2)"></span>Recent News (7 days)</div><div id="news-section">${renderNewsItems(news)}</div></div>
  ${upgradesData&&upgradesData.length?buildUpgradeTable(upgradesData):''}
  ${snap.ptMean?buildPriceTargetCard(snap):''}
  ${snap.earningsTrend&&snap.earningsTrend.length?buildEarningsTrendCard(snap.earningsTrend):''}
  ${snap.earningsTrend&&snap.earningsTrend.length?_buildMultipleHistoryCard(snap.ticker):''}
  ${snap.earningsTrend&&snap.earningsTrend.length?_buildNextFYCard(snap.ticker):''}
  ${snap.recTrend&&snap.recTrend.length?buildRecTrendCard(snap.recTrend):''}`;
  if(bbData)renderBBChart(bbData,{closes:bbData.bufferedCloses||hist.closes});
  renderVolChart(hist,hist1y,hist2y,currentBBSpan||'6m',avgVol20);
  renderHVRChart(snap.ticker,currentBBSpan||'6m',hist2y);
  if(hist1y)renderVPChart(hist1y,snap.price,_w52h,_w52l);
  if(hist2y&&hist2ySP)_initRelPerfChart(snap.ticker,hist2y,hist2ySP,earningsHistory,currentRPSpan||'2y');
  if(snap.earningsTrend&&snap.earningsTrend.length&&hist2y)_renderMultipleHistoryChart(snap.ticker,hist2y);
  if(snap.earningsTrend&&snap.earningsTrend.length&&hist2y)_renderNextFYChart(snap.ticker,hist2y);
}

function renderBBChart(bbData,hist){
  const labels=bbData.timestamps.map(d=>{if(!(d instanceof Date))d=new Date(typeof d==='number'&&d<1e10?d*1000:d);return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});});
  const rsiVals=computeRSI(hist.closes.filter(c=>c!==null));
  const bbCtx=document.getElementById('bb-chart')?.getContext('2d');
  if(bbCtx){
    if(window._bbChart)window._bbChart.destroy();
    // Gap Fill box overlay -- same afterDraw mechanism as the Relative
    // Performance chart's earningsPlugin, applied to real price levels
    // instead of normalized-to-100 values. Reads the full 2Y hist2y_
    // directly (regardless of the chart's currently selected 6M/1Y/2Y
    // span) so gap detection is always based on complete history. Only
    // OPEN (unfilled) gaps are drawn, and only if their date falls within
    // the currently visible window -- filled gaps are intentionally
    // omitted to keep the chart focused on what's still actionable.
    const gapPlugin={
      id:'bbGapOverlay',
      afterDraw(chart){
        if(!getGapOverlayToggle())return;
        const t=document.getElementById('ticker-select')?.value||currentTicker;
        if(!t)return;
        const h2=S.get('hist2y_'+t);
        if(!h2?.timestamps||!h2.opens||!h2.highs||!h2.lows)return;
        const events=_computeGapEvents(t,h2);
        if(!events||!events.length)return;
        const visibleDates=bbData.timestamps.map(_tkDateStr);
        const dateToIdx={};visibleDates.forEach((d,i)=>{dateToIdx[d]=i;});
        const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
        c.save();
        c.setLineDash([3,3]);c.lineWidth=1;
        events.filter(e=>!e.filled).forEach(e=>{
          const gapDateStr=_tkDateStr(h2.timestamps[e.index]);
          const startIdx=dateToIdx[gapDateStr];
          if(startIdx==null)return; // gap falls outside the currently visible span
          const xStart=xs.getPixelForValue(startIdx);
          const xEnd=xs.right;
          const yTop=ys.getPixelForValue(Math.max(e.prevClose,e.open));
          const yBot=ys.getPixelForValue(Math.min(e.prevClose,e.open));
          c.strokeStyle=e.direction==='up'?'rgba(0,212,170,0.9)':'rgba(255,71,87,0.9)';
          c.strokeRect(xStart,yTop,Math.max(xEnd-xStart,2),Math.max(yBot-yTop,2));
        });
        c.setLineDash([]);
        c.restore();
      }
    };
    window._bbChart=new Chart(bbCtx,{type:'line',data:{labels,datasets:[{data:bbData.closes,borderColor:'#e8eaf0',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false},{data:bbData.sma20,borderColor:'#7c6af7',borderWidth:1,pointRadius:0,borderDash:[4,3],fill:false},{data:bbData.upper,borderColor:'#ff4757',borderWidth:1,pointRadius:0,borderDash:[2,3],fill:false},{data:bbData.lower,borderColor:'#00c896',borderWidth:1,pointRadius:0,borderDash:[2,3],fill:false}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{ticks:{color:'#555870',font:{size:9},maxTicksLimit:6},grid:{color:'#2a2e38'}},y:{ticks:{color:'#555870',font:{size:9}},grid:{color:'#2a2e38'}}}},plugins:[gapPlugin]});
  }
  const rsiCtx=document.getElementById('rsi-chart')?.getContext('2d');
  if(rsiCtx&&rsiVals.some(v=>v!=null)){
    // rsiVals can now be LONGER than labels when hist carries lookback
    // buffer (see _computeBBData/toggleBBSpan) -- the old assumption here
    // was that rsiVals could only ever be shorter (computeRSI eating into
    // an unbuffered window), so it only trimmed labels down to match.
    // Handles both directions now: whichever side has extra gets trimmed
    // to match the other, always keeping the most recent values.
    const rsiTrimmed=rsiVals.length>labels.length?rsiVals.slice(rsiVals.length-labels.length):rsiVals;
    const rsiLabels=rsiVals.length>labels.length?labels:labels.slice(labels.length-rsiVals.length);
    const ob=rsiTrimmed.map(v=>v>=70?v:null),os=rsiTrimmed.map(v=>v<=30?v:null);
    if(window._rsiChart)window._rsiChart.destroy();
    window._rsiChart=new Chart(rsiCtx,{type:'line',data:{labels:rsiLabels,datasets:[{data:ob,borderColor:'transparent',backgroundColor:'rgba(255,71,87,0.25)',fill:{target:{value:70},above:'rgba(255,71,87,0.25)',below:'transparent'},pointRadius:0,tension:0.2,spanGaps:false},{data:os,borderColor:'transparent',backgroundColor:'rgba(0,200,150,0.25)',fill:{target:{value:30},above:'transparent',below:'rgba(0,200,150,0.25)'},pointRadius:0,tension:0.2,spanGaps:false},{label:'RSI',data:rsiTrimmed,borderColor:'#7c6af7',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{ticks:{display:false},grid:{color:'#2a2e38'}},y:{min:0,max:100,ticks:{color:'#555870',font:{size:9},stepSize:30},grid:{color:'#2a2e38'}}}},plugins:[{id:'rsiLines',afterDraw(chart){const c=chart.ctx,x=chart.scales.x,y=chart.scales.y;const y70=y.getPixelForValue(70),y30=y.getPixelForValue(30);c.save();c.setLineDash([4,3]);c.lineWidth=1;c.strokeStyle='rgba(255,71,87,0.7)';c.beginPath();c.moveTo(x.left,y70);c.lineTo(x.right,y70);c.stroke();c.strokeStyle='rgba(0,200,150,0.7)';c.beginPath();c.moveTo(x.left,y30);c.lineTo(x.right,y30);c.stroke();c.setLineDash([]);c.font='9px DM Mono,monospace';c.fillStyle='rgba(255,71,87,0.9)';c.fillText('70',x.right+3,y70+3);c.fillStyle='rgba(0,200,150,0.9)';c.fillText('30',x.right+3,y30+3);c.restore();}}]});
  }
  // MACD reads the full raw hist2y_ cache directly rather than the
  // buffered `hist` param -- unlike Bollinger's bounded 20-day SMA, EMA
  // carries decaying memory of ALL prior closes, so it needs real history
  // to converge (the existing ~19-day buffer that's plenty for RSI's
  // 14-period lookback would leave a 26-period EMA barely seeded, or
  // entirely null, for short spans). Sliced down to the display window
  // afterward, same trim-to-match-labels approach already used for RSI
  // above, since a rare gap day can shift array lengths by a day or two.
  const _macdT=document.getElementById('ticker-select')?.value||currentTicker;
  const _macdH2=S.get('hist2y_'+_macdT);
  const macdCtx=document.getElementById('macd-chart')?.getContext('2d');
  if(macdCtx&&_macdH2?.closes){
    const macd=computeMACD(_macdH2.closes);
    const trim=arr=>arr.length>labels.length?arr.slice(arr.length-labels.length):arr;
    const macdLabels=macd.macdLine.length>labels.length?labels:labels.slice(labels.length-macd.macdLine.length);
    const macdLine=trim(macd.macdLine),signalLine=trim(macd.signalLine),histogram=trim(macd.histogram);
    if(window._macdChart)window._macdChart.destroy();
    window._macdChart=new Chart(macdCtx,{data:{labels:macdLabels,datasets:[{type:'bar',data:histogram,backgroundColor:histogram.map(v=>v==null?'transparent':v>=0?'rgba(0,200,150,0.5)':'rgba(255,71,87,0.5)'),borderWidth:0},{type:'line',data:macdLine,borderColor:'#4fc3f7',borderWidth:1.5,pointRadius:0,tension:0.15,fill:false},{type:'line',data:signalLine,borderColor:'#ff9f43',borderWidth:1.5,pointRadius:0,tension:0.15,fill:false}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{ticks:{display:false},grid:{color:'#2a2e38'}},y:{ticks:{color:'#555870',font:{size:9}},grid:{color:'#2a2e38'}}}},plugins:[{id:'macdZeroLine',afterDraw(chart){const c=chart.ctx,x=chart.scales.x,y=chart.scales.y;const y0=y.getPixelForValue(0);c.save();c.strokeStyle='#555870';c.lineWidth=1;c.beginPath();c.moveTo(x.left,y0);c.lineTo(x.right,y0);c.stroke();c.restore();}}]});
    const statusEl=document.getElementById('macd-status');
    if(statusEl)statusEl.textContent=_macdStatusText(macd.macdLine,macd.signalLine,macd.histogram);
  }
}

// ── Relative Performance Chart vs S&P 500 ────────────────────────────────────

// State for earnings overlay toggle -- persisted to localStorage
function getRelPerfEarningsToggle(){return S.get('rp_earnings_toggle')!=='off';}

// State for total return toggle -- persisted to localStorage
function getRPTotalReturn(){return S.get('rp_total_return')==='on';}

// The Total Return toggle belongs to the Relative Performance card ONLY.
// The history object handed to the Ticker tab therefore always carries the
// ACTUAL closes in .closes (what 52W tiles, IVR range, gap detection, RSI,
// and the multiple-history price lines must use) and the dividend-adjusted
// series separately in .adjcloses (null when unavailable). Mixing adjusted
// closes with raw opens/highs/lows made gap detection invent gaps.
function _buildTickerHist2y(h2){
  if(!h2||!Array.isArray(h2.timestamps))return null;
  return{
    timestamps:h2.timestamps.map(d=>new Date(d*1000)),
    closes:h2.closes,
    adjcloses:h2.adjcloses||null,
    volumes:h2.volumes||null,
    opens:h2.opens||null,
    highs:h2.highs||null,
    lows:h2.lows||null
  };
}

// The one place the Total Return choice is applied to the ticker's own
// series: returns a view whose .closes is the adjusted series when the
// toggle is on and adjusted closes exist, else the history unchanged.
function _rpTickerSeries(hist2y){
  if(!hist2y||!getRPTotalReturn()||!hist2y.adjcloses)return hist2y;
  return{...hist2y,closes:hist2y.adjcloses};
}

function toggleRPTotalReturn(){
  const newVal=!getRPTotalReturn();
  S.set('rp_total_return',newVal?'on':'off');
  const btn=document.getElementById('rp-tr-btn');
  if(btn)btn.style.opacity=newVal?'1':'0.4';
  _triggerRelPerfRedraw();
}

let _rpCmpMenuOpen=false;

function _closeRPCompareMenu(){
  _rpCmpMenuOpen=false;
  const el=document.getElementById('rp-cmp-menu');
  if(el)el.remove();
}

function _openRPCompareMenu(btnEl){
  _closeRPCompareMenu();
  _rpCmpMenuOpen=true;
  const t=currentTicker;
  const cmpTicker=S.get('rp_compare_'+t)||'';
  const opts=(watchlist||[]).filter(x=>x!==t).sort();

  // Full-screen backdrop + centered list -- same proven pattern as modal-overlay
  // elsewhere in the app, rather than a custom positioned popover with manual
  // dismissal listeners (which was unreliable on iOS for this element).
  const backdrop=document.createElement('div');
  backdrop.id='rp-cmp-menu';
  backdrop.style.cssText=
    'position:fixed;inset:0;z-index:500;background:rgba(0,0,0,0.5);'+
    'display:flex;align-items:center;justify-content:center;padding:20px';

  const box=document.createElement('div');
  box.style.cssText=
    'background:var(--surface);border:1px solid var(--border);border-radius:var(--radius-lg);'+
    'max-width:280px;width:100%;max-height:70vh;overflow-y:auto;padding:8px 0';

  const rows=opts.map(x=>
    `<div data-rp-cmp-opt="${x}" style="padding:10px 16px;cursor:pointer;font-family:var(--mono);font-size:13px;color:${x===cmpTicker?'var(--accent)':'var(--text2)'}">${x}${x===cmpTicker?' ✓':''}</div>`
  ).join('');

  box.innerHTML=
    '<div style="font-family:var(--sans);font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:var(--text3);padding:8px 16px 10px;border-bottom:1px solid var(--border)">Compare with</div>'+
    `<div data-rp-cmp-opt="" style="padding:10px 16px;cursor:pointer;font-family:var(--mono);font-size:13px;color:var(--text3);border-bottom:1px solid var(--border)">— None —</div>`+
    rows;

  box.addEventListener('click',e=>{
    const optEl=e.target.closest('[data-rp-cmp-opt]');
    if(optEl){
      setRPCompareTicker(optEl.dataset.rpCmpOpt);
      _closeRPCompareMenu();
    }
  });
  // Tapping the backdrop itself (outside the box) closes the menu
  backdrop.addEventListener('click',e=>{
    if(e.target===backdrop)_closeRPCompareMenu();
  });

  backdrop.appendChild(box);
  document.body.appendChild(backdrop);
}

function setRPCompareTicker(cmp){
  const t=currentTicker;
  if(!t)return;
  if(cmp) S.set('rp_compare_'+t,cmp);
  else S.del('rp_compare_'+t);
  // Update trigger button label
  const btn=document.getElementById('rp-cmp-btn');
  if(btn)btn.textContent=cmp?'Compare: '+cmp+' ▾':'+ Compare ▾';
  // Update legend visibility
  const cmpLegend=document.getElementById('rp-cmp-legend');
  if(cmpLegend){
    cmpLegend.style.display=cmp?'flex':'none';
    const cmpSpan=cmpLegend.querySelector('[data-rp-label="compare"]');
    if(cmpSpan)cmpSpan.textContent=cmp+(getRPTotalReturn()?' (TR)':'');
  }
  _triggerRelPerfRedraw();
}

function _triggerRelPerfRedraw(){
  const t=currentTicker;
  const useTR=getRPTotalReturn();
  const h2c=S.get('hist2y_'+t);
  const tkCloses=useTR&&h2c?.adjcloses?h2c.adjcloses:h2c?.closes;
  if(!h2c||!tkCloses)return;
  const spKey=useTR?'hist2y_sp500tr':'hist2y_sp500';
  const spc=S.get(spKey)||(useTR?S.get('hist2y_sp500'):null);
  if(!spc)return;

  // Comparison ticker (optional third series)
  const cmpTicker=S.get('rp_compare_'+t)||'';
  let cmpData=null;
  let cmpC=null;
  if(cmpTicker){
    cmpC=S.get('hist2y_'+cmpTicker);
    if(cmpC&&cmpC.closes&&cmpC.closes.length>=2){
      const cmpCloses=useTR&&cmpC.adjcloses?cmpC.adjcloses:cmpC.closes;
      cmpData={timestamps:cmpC.timestamps,closes:cmpCloses};
      // Note if TR was requested but adjcloses unavailable
      if(useTR&&!cmpC.adjcloses){
        const cmpSpan=document.querySelector('[data-rp-label="compare"]');
        if(cmpSpan)cmpSpan.textContent=cmpTicker+' (price only)';
      }
    }
  }

  renderRelPerfChart(t,
    {timestamps:h2c.timestamps,closes:tkCloses},
    {timestamps:spc.timestamps,closes:spc.closes},
    _getEarningsWithOverrides(t),currentRPSpan||'2y',
    cmpData?{ticker:cmpTicker,...cmpData}:null);

  // Update legend labels to reflect current TR state
  const trSuffix=useTR?' (TR)':'';
  const legend=document.getElementById('rp-legend');
  if(legend){
    const spans=legend.querySelectorAll('span[data-rp-label]');
    spans.forEach(s=>{
      if(s.dataset.rpLabel==='ticker') s.textContent=t+trSuffix;
      if(s.dataset.rpLabel==='sp500') s.textContent='S&P 500'+trSuffix;
      if(s.dataset.rpLabel==='compare'&&cmpTicker){
        const hasTRData=!!cmpC?.adjcloses;
        s.textContent=cmpTicker+(useTR?(hasTRData?' (TR)':' (price only)'):'');
      }
    });
    const cmpLegend=document.getElementById('rp-cmp-legend');
    if(cmpLegend)cmpLegend.style.display=cmpTicker?'flex':'none';
  }
  // Update subtitle
  const sub=document.getElementById('rp-subtitle');
  if(sub) sub.textContent='Both lines indexed to 100 at start of window. Stock line above S&P line = outperforming.'+(useTR?' Dividends reinvested (total return.)':'');
}

function toggleRPSpan(span){
  currentRPSpan=span;
  ['6m','1y','2y'].forEach(s=>{
    const btn=document.getElementById('rp-btn-'+s);
    if(btn)btn.style.opacity=s===span?'1':'0.4';
  });
  _triggerRelPerfRedraw();
  const titleEl=document.getElementById('rp-title-span');
  if(titleEl){
    const label=span==='6m'?'6 Months':span==='1y'?'1 Year':'2 Years';
    titleEl.textContent='Relative Performance vs S\u0026P 500 ('+label+')';
  }
}

function toggleRelPerfEarnings(){
  S.set('rp_earnings_toggle',getRelPerfEarningsToggle()?'off':'on');
  _triggerRelPerfRedraw();
  const btn=document.getElementById('rp-earn-btn');
  if(btn)btn.style.opacity=getRelPerfEarningsToggle()?'1':'0.4';
}

// ── Earnings date manual overrides ───────────────────────────────────────────
// Each estimated earnings entry can have an optional user override:
//   {date:'YYYY-MM-DD', hour:'bmo'|'amc'|null, addedTs:string}
// Overrides are stored inside each entry's .override field in earnings_hist_TICKER.
// Auto-purge: entries older than 730 days are removed on read.

function _getEarningsWithOverrides(ticker){
  const cache=S.get('earnings_hist_'+ticker);
  if(!cache?.data)return[];
  const cutoff=new Date();cutoff.setDate(cutoff.getDate()-730);
  const cutoffStr=cutoff.toISOString().split('T')[0];
  // Purge old entries
  const fresh=cache.data.filter(e=>{
    const d=e.override?.date||e.date;
    return d>=cutoffStr;
  });
  if(fresh.length!==cache.data.length)
    S.set('earnings_hist_'+ticker,{...cache,data:fresh});
  return fresh;
}

function _effectiveEarningsDate(e){
  // Returns the date and hour to actually use for chart/analysis
  return{
    date:e.override?.date||e.date,
    hour:e.override?.hour!=null?e.override.hour:e.hour,
    isOverride:!!e.override,
    source:e.source
  };
}

let _overrideModalTicker=null;
let _overrideModalIdx=null;

// Detects a likely missing quarterly earnings report by checking the
// largest gap between consecutive known dates (and between the start of
// available price history and the first known date, and the last known
// date and the end of that history) against a threshold comfortably wider
// than one normal quarterly cycle (~91 days) -- catches a genuinely
// missing quarter (e.g. a recent spinoff whose earnings history is much
// shorter than its price history) without false-flagging normal BMO/AMC
// timing variance or a single slightly-early/late report.
const EARNINGS_GAP_THRESHOLD_DAYS=150;
function _hasLikelyMissingEarningsQuarter(ticker,hist2y){
  if(!hist2y?.timestamps?.length)return false;
  const entries=_getEarningsWithOverrides(ticker);
  const dates=entries.map(e=>{
    const eff=_effectiveEarningsDate(e);
    return eff?.date?new Date(eff.date+'T12:00:00Z').getTime():null;
  }).filter(t=>t!=null).sort((a,b)=>a-b);

  const histStart=_parseHist2yDate(hist2y.timestamps[0])?.getTime();
  const histEnd=_parseHist2yDate(hist2y.timestamps[hist2y.timestamps.length-1])?.getTime();
  if(histStart==null||histEnd==null)return false;

  const gaps=[];
  if(dates.length){
    gaps.push(dates[0]-histStart);
    for(let i=1;i<dates.length;i++)gaps.push(dates[i]-dates[i-1]);
    gaps.push(histEnd-dates[dates.length-1]);
  }else{
    gaps.push(histEnd-histStart);
  }
  const maxGapDays=Math.max(...gaps)/86400000;
  return maxGapDays>EARNINGS_GAP_THRESHOLD_DAYS;
}

// Manually add an earnings date the automatic sources (Finnhub calendar,
// the app's own confirmed-date cache) don't have -- most useful for
// recently spun-off or newly listed tickers whose earnings history as a
// distinct reporting entity is much shorter than their price history.
// Reuses the same earnings_hist_ storage and rendering as every other
// entry, so the chart's vertical lines and the reaction-pattern analysis
// pick it up automatically with no separate wiring.
function openAddEarningsDateModal(ticker){
  let el=document.getElementById('earn-add-modal');
  if(!el){
    el=document.createElement('div');
    el.className='modal-overlay';
    el.id='earn-add-modal';
    document.body.appendChild(el);
    el.addEventListener('click',e=>{if(e.target===el)_closeAddEarningsDateModal();});
  }
  el.innerHTML=
    '<div class="modal-box" style="max-width:360px;max-height:80vh;overflow-y:auto">'+
      '<div class="modal-title">Add Earnings Date</div>'+
      '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:12px;line-height:1.6">'+
        'Manually add a known past earnings date the automatic sources don\'t have -- most useful for recently spun-off or newly listed companies with thin tracked history. '+
        'Enter the actual US Eastern date, as shown on financial sites such as Earnings Whispers or Yahoo Finance.'+
      '</div>'+
      '<div class="input-group" style="margin-bottom:10px">'+
        '<label class="input-label">Earnings date (ET)</label>'+
        '<input class="input" type="date" id="earn-add-date">'+
      '</div>'+
      '<div class="input-group" style="margin-bottom:14px">'+
        '<label class="input-label">Announcement timing (optional)</label>'+
        '<div style="display:flex;gap:6px;margin-top:4px">'+
          '<button id="earn-add-hour-bmo" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:0.4" onclick="_setAddEarnHourBtn(&quot;bmo&quot;)">BMO</button>'+
          '<button id="earn-add-hour-amc" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:0.4" onclick="_setAddEarnHourBtn(&quot;amc&quot;)">AMC</button>'+
          '<button id="earn-add-hour-unk" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:1" onclick="_setAddEarnHourBtn(null)">Unknown</button>'+
        '</div>'+
        '<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-top:4px">BMO = Before Market Open &nbsp;·&nbsp; AMC = After Market Close</div>'+
      '</div>'+
      '<div style="display:flex;gap:8px">'+
        '<button class="btn btn-secondary btn-sm" onclick="_closeAddEarningsDateModal()">Cancel</button>'+
        '<button class="btn btn-primary btn-sm" onclick="_saveAddEarningsDate(&quot;'+ticker+'&quot;)">Add Date</button>'+
      '</div>'+
    '</div>';
  el.dataset.hour='';
  el.classList.add('open');
}
function _setAddEarnHourBtn(hour){
  const el=document.getElementById('earn-add-modal');
  if(el)el.dataset.hour=hour||'';
  const bmoBtn=document.getElementById('earn-add-hour-bmo');
  const amcBtn=document.getElementById('earn-add-hour-amc');
  const unkBtn=document.getElementById('earn-add-hour-unk');
  if(bmoBtn)bmoBtn.style.opacity=hour==='bmo'?'1':'0.4';
  if(amcBtn)amcBtn.style.opacity=hour==='amc'?'1':'0.4';
  if(unkBtn)unkBtn.style.opacity=!hour?'1':'0.4';
}
function _closeAddEarningsDateModal(){
  const el=document.getElementById('earn-add-modal');
  if(el)el.classList.remove('open');
}
function _saveAddEarningsDate(ticker){
  const dateEl=document.getElementById('earn-add-date');
  const el=document.getElementById('earn-add-modal');
  const dateVal=dateEl?.value;
  if(!dateVal){toast('Please enter a date');return;}
  const hourRaw=el?.dataset.hour||'';
  const hour=hourRaw==='bmo'?'bmo':hourRaw==='amc'?'amc':null;

  const cache=S.get('earnings_hist_'+ticker);
  const data=cache?.data?[...cache.data]:[];
  // Reject an exact-date duplicate -- editing an existing entry should go
  // through the normal Override flow instead of creating a second row for
  // the same date.
  if(data.some(e=>(e.override?.date||e.date)===dateVal)){
    toast('An earnings date entry already exists for '+dateVal);
    return;
  }
  data.push({date:dateVal,hour,gapPct:null,direction:null,source:'manual'});
  data.sort((a,b)=>(a.override?.date||a.date).localeCompare(b.override?.date||b.date));
  S.set('earnings_hist_'+ticker,{...(cache||{}),data});
  _closeAddEarningsDateModal();
  toast('Earnings date added');
  if(currentTicker===ticker)restoreTickerFromCache(ticker);
}

// ----------------------------------------------------------------------------
// Upcoming-earnings correction (build 562). The provider's next earnings date
// can be stale (a cancelled or moved report) or skipped (a missing quarter).
// The strip below offers "Correct"; the sheet saves earnings_override_<T> via
// setEarningsOverride() in helpers.js, which every snap writer already honors.
// ----------------------------------------------------------------------------
function _earningsStripHtml(snap){
  const t=snap.ticker;
  const manual=snap.earningsSource==='manual';
  const kind=snap.earningsManualKind;
  if(!snap.earningsDate&&!(manual&&kind==='none'))return '';
  const timing=h=>h==='bmo'?' (before open)':h==='amc'?' (after close)':'';
  const q="'"+t+"'";
  const link=(label,fn)=>'<span onclick="'+fn+'" style="color:var(--accent3);cursor:pointer;font-size:10px;flex-shrink:0">'+label+'</span>';
  const pill=manual?'<span style="font-size:9px;padding:1px 7px;border-radius:999px;background:rgba(124,106,255,0.18);color:var(--accent3);margin-left:6px">manual</span>':'';
  const head=kind==='none'
    ?'<span style="color:var(--text3)">Earnings: none upcoming'+pill+'</span>'
    :'<span>Earnings: '+_escHtml(snap.earningsDate)+timing(snap.earningsHour)+pill+'</span>';
  const subs=[];
  if(manual&&kind==='none')subs.push('Hid provider date '+_escHtml(snap.earningsProviderDate||'')+' &nbsp;'+link('Reset','_resetUpcomingEarnings('+q+')'));
  else if(manual)subs.push((snap.earningsProviderDate?'Provider says '+_escHtml(snap.earningsProviderDate):'Provider lists no date')+' &nbsp;'+link('Reset','_resetUpcomingEarnings('+q+')'));
  if(manual&&snap.earningsProviderChange)
    subs.push('Provider now shows '+_escHtml(snap.earningsProviderChange)+'. '+link('Use it','_resetUpcomingEarnings('+q+')')+' &nbsp;'+link('Keep mine','_keepUpcomingEarnings('+q+')'));
  const gap=snap.earningsDate?_earningsGapHint(t,snap.earningsDate):null;
  if(gap)subs.push('<span style="color:var(--warn)">'+_escHtml(gap.text)+'</span>');
  const boxStyle=kind==='none'?'margin-top:10px;background:var(--surface2);border:1px dashed var(--border)':'margin-top:10px';
  return '<div class="earnings-warn" style="'+boxStyle+'">'
    +'<div style="display:flex;justify-content:space-between;align-items:center;gap:8px">'+head+link(manual?'Change':'Correct','openUpcomingEarningsModal('+q+')')+'</div>'
    +(subs.length?'<div style="font-size:10px;margin-top:6px;color:var(--text3);line-height:1.7">'+subs.join('<br>')+'</div>':'')
    +'</div>';
}
function _afterUpcomingEarningsChange(t){
  if(typeof currentTicker!=='undefined'&&currentTicker===t)restoreTickerFromCache(t);
}
function _resetUpcomingEarnings(t){
  if(clearEarningsOverride(t))toast('Using the provider date');
  _afterUpcomingEarningsChange(t);
}
function _keepUpcomingEarnings(t){
  if(keepEarningsOverride(t))toast('Keeping your date');
  _afterUpcomingEarningsChange(t);
}
function openUpcomingEarningsModal(ticker){
  const snap=S.get('snap_'+ticker)||{};
  const prov=_snapProviderEarnings(snap);
  const ov=getEarningsOverride(ticker);
  const canHide=!!prov.date&&prov.date>=_todayET();
  const hint=prov.date?_earningsGapHint(ticker,prov.date):null;
  let el=document.getElementById('earn-up-modal');
  if(!el){
    el=document.createElement('div');
    el.className='modal-overlay';
    el.id='earn-up-modal';
    document.body.appendChild(el);
    el.addEventListener('click',e=>{if(e.target===el)_closeUpcomingEarningsModal();});
  }
  const provTxt=prov.date
    ?'Provider says '+_escHtml(prov.date)+(prov.hour==='bmo'?' (before open)':prov.hour==='amc'?' (after close)':'')
    :'The provider lists no upcoming date';
  el.innerHTML=
    '<div class="modal-box" style="max-width:360px;max-height:80vh;overflow-y:auto">'+
      '<div class="modal-title modal-title-neutral">Correct Earnings Date</div>'+
      '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:12px;line-height:1.6">'+_escHtml(ticker)+' -- '+provTxt+'.'+
        (hint?'<br><span style="color:var(--warn)">'+_escHtml(hint.text)+'</span>':'')+
      '</div>'+
      '<div id="earn-up-opt-date" onclick="_setUpcomingEarnMode(&quot;date&quot;)" style="border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:8px;cursor:pointer">'+
        '<div style="font-family:var(--mono);font-size:12px;color:var(--text)">Set a different date</div>'+
        '<div id="earn-up-datebox" style="margin-top:8px">'+
          '<input class="input" type="date" id="earn-up-date" value="'+(ov&&ov.mode==='date'?_escHtml(ov.date):'')+'" onclick="event.stopPropagation()">'+
          '<div style="display:flex;gap:6px;margin-top:8px">'+
            '<button id="earn-up-hour-bmo" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:0.4" onclick="event.stopPropagation();_setUpcomingEarnHour(&quot;bmo&quot;)">BMO</button>'+
            '<button id="earn-up-hour-amc" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:0.4" onclick="event.stopPropagation();_setUpcomingEarnHour(&quot;amc&quot;)">AMC</button>'+
            '<button id="earn-up-hour-unk" class="btn btn-secondary" style="flex:1;font-size:11px;opacity:1" onclick="event.stopPropagation();_setUpcomingEarnHour(null)">Unknown</button>'+
          '</div>'+
        '</div>'+
      '</div>'+
      (canHide?
      '<div id="earn-up-opt-none" onclick="_setUpcomingEarnMode(&quot;none&quot;)" style="border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:10px;cursor:pointer">'+
        '<div style="font-family:var(--mono);font-size:12px;color:var(--text)">Already reported, no upcoming date</div>'+
      '</div>':'')+
      '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);line-height:1.6;margin-bottom:14px">Enter the US Eastern date. A manual date stays until it passes. If the provider later shows a different date, you will be asked whether to switch.</div>'+
      '<div style="display:flex;gap:8px">'+
        '<button class="btn btn-secondary btn-sm" onclick="_closeUpcomingEarningsModal()">Cancel</button>'+
        '<button class="btn btn-primary btn-sm" onclick="_saveUpcomingEarnings(&quot;'+_escHtml(ticker)+'&quot;)">Save</button>'+
      '</div>'+
    '</div>';
  el.dataset.mode=(ov&&ov.mode==='none'&&canHide)?'none':'date';
  el.dataset.hour=(ov&&ov.mode==='date'&&ov.hour)?ov.hour:'';
  _setUpcomingEarnMode(el.dataset.mode);
  _setUpcomingEarnHour(el.dataset.hour||null);
  el.classList.add('open');
}
function _setUpcomingEarnMode(mode){
  const el=document.getElementById('earn-up-modal');
  if(el)el.dataset.mode=mode;
  const optDate=document.getElementById('earn-up-opt-date');
  const optNone=document.getElementById('earn-up-opt-none');
  const box=document.getElementById('earn-up-datebox');
  if(optDate)optDate.style.borderColor=mode==='date'?'var(--accent)':'var(--border)';
  if(optNone)optNone.style.borderColor=mode==='none'?'var(--accent)':'var(--border)';
  if(box)box.style.display=mode==='date'?'block':'none';
}
function _setUpcomingEarnHour(hour){
  const el=document.getElementById('earn-up-modal');
  if(el)el.dataset.hour=hour||'';
  const b=document.getElementById('earn-up-hour-bmo'),a=document.getElementById('earn-up-hour-amc'),u=document.getElementById('earn-up-hour-unk');
  if(b)b.style.opacity=hour==='bmo'?'1':'0.4';
  if(a)a.style.opacity=hour==='amc'?'1':'0.4';
  if(u)u.style.opacity=!hour?'1':'0.4';
}
function _closeUpcomingEarningsModal(){
  const el=document.getElementById('earn-up-modal');
  if(el)el.classList.remove('open');
}
function _saveUpcomingEarnings(ticker){
  const el=document.getElementById('earn-up-modal');
  if(!el)return;
  let res;
  if(el.dataset.mode==='none')res=setEarningsOverride(ticker,{mode:'none'});
  else{
    const d=document.getElementById('earn-up-date')?.value;
    if(!d){toast('Enter a date');return;}
    res=setEarningsOverride(ticker,{mode:'date',date:d,hour:el.dataset.hour||null});
  }
  if(!res.ok){toast(res.reason);return;}
  _closeUpcomingEarningsModal();
  toast('Earnings date updated');
  _afterUpcomingEarningsChange(ticker);
}

// Removes a manually-added earnings date entry entirely -- scoped to
// source==='manual' only, not available for auto-fetched entries (Finnhub
// calendar, auto-confirmed, gap-estimated), since deleting one of those
// would just have it silently reappear on the next refresh and create
// confusing "I deleted it but it came back" behavior. A manually-added
// entry has no such automatic source to re-add it, so deletion here is
// genuinely final and unambiguous. idx is resolved against the same
// _getEarningsWithOverrides(ticker) list the row was rendered from,
// matching how openEarningsOverrideModal/_saveEarningsOverride already
// resolve idx -- same indexing convention throughout this file.
function deleteManualEarningsDate(ticker,idx){
  const entries=_getEarningsWithOverrides(ticker);
  const entry=entries[idx];
  if(!entry||entry.source!=='manual'){toast('Can only delete manually-added dates');return;}
  const cache=S.get('earnings_hist_'+ticker);
  if(!cache?.data)return;
  const data=cache.data.filter((e,i)=>i!==idx);
  S.set('earnings_hist_'+ticker,{...cache,data});
  toast('Earnings date removed');
  if(currentTicker===ticker)restoreTickerFromCache(ticker);
}

function openEarningsOverrideModal(ticker,idx){
  _overrideModalTicker=ticker;
  _overrideModalIdx=idx;
  const entries=_getEarningsWithOverrides(ticker);
  const entry=entries[idx];
  if(!entry)return;

  const eff=_effectiveEarningsDate(entry);
  const existingOverride=entry.override;

  let el=document.getElementById('earn-override-modal');
  if(!el){
    el=document.createElement('div');
    el.className='modal-overlay';
    el.id='earn-override-modal';
    document.body.appendChild(el);
    el.addEventListener('click',e=>{if(e.target===el)_closeEarningsOverrideModal();});
  }

  // Look up confirmed cache entry for this slot (±25 days)
  const _confCache=S.get('earnings_confirmed_'+ticker)||[];
  const _confEntry=_confCache.find(c=>Math.abs(new Date(c.date)-new Date(entry.date))<26*86400000)||null;
  const _confDateStr=_confEntry?_confEntry.date:null;
  const _confHour=_confEntry?(_confEntry.hour||null):null;
  const _confHourLabel=_confHour==='bmo'?' BMO':_confHour==='amc'?' AMC':'';

  el.innerHTML=
    '<div class="modal-box" style="max-width:360px;max-height:80vh;overflow-y:auto">'+
      '<div class="modal-title">Override Earnings Date</div>'+
      '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:12px;line-height:1.6">'+
        'Enter the actual US Eastern date of the earnings announcement.<br>'+
        'Use the date shown on financial sites such as Earnings Whispers or Yahoo Finance — '+
        'this should be the ET calendar date, which may differ from your local date for late-evening announcements.'+
      '</div>'+
      // Algorithm estimate
      '<div style="font-family:var(--mono);font-size:10px;color:var(--text3);margin-bottom:6px">'+
        'Algorithm estimate: <span style="color:var(--text2)">'+entry.date+'</span>'+
        (entry.source==='manual'?' <span style="color:var(--accent)">(manually added)</span>':entry.source==='gap-estimated'?' <span style="color:var(--warn)">(gap-estimated)</span>':entry.source==='auto-confirmed'?' <span style="color:var(--accent)">(auto-confirmed)</span>':' (time-estimated)')+
      '</div>'+
      // Confirmed cache entry (if available)
      (_confDateStr?
        '<div style="background:rgba(0,212,170,0.08);border:1px solid rgba(0,212,170,0.3);border-radius:6px;padding:8px;margin-bottom:10px">'+
          '<div style="font-family:var(--mono);font-size:9px;color:var(--accent);text-transform:uppercase;letter-spacing:0.5px;margin-bottom:4px">Confirmed from prior fetch</div>'+
          '<div style="font-family:var(--mono);font-size:13px;font-weight:600;color:var(--text)">'+_confDateStr+_confHourLabel+'</div>'+
          (existingOverride?.date===_confDateStr?
            '<div style="font-family:var(--mono);font-size:9px;color:var(--accent);margin-top:4px">&#x2713; Already matches your override</div>':
            '<button class="btn btn-secondary" style="margin-top:8px;font-size:11px;width:100%" onclick="_acceptConfirmedDate()">&#x2713; Accept this date</button>')+
        '</div>':'')+
      '<div class="input-group" style="margin-bottom:10px">'+
        '<label class="input-label">Actual earnings date (ET)</label>'+
        '<input class="input" type="date" id="earn-override-date" value="'+(existingOverride?.date||entry.date)+'">'+
      '</div>'+
      '<div class="input-group" style="margin-bottom:14px">'+
        '<label class="input-label">Announcement timing (optional)</label>'+
        '<div style="display:flex;gap:6px;margin-top:4px">'+
          '<button id="earn-hour-bmo" class="btn btn-secondary" style="flex:1;font-size:11px;'+(eff.hour==='bmo'?'opacity:1':'opacity:0.4')+'" onclick="_setEarnHourBtn(&quot;bmo&quot;)">BMO</button>'+
          '<button id="earn-hour-amc" class="btn btn-secondary" style="flex:1;font-size:11px;'+(eff.hour==='amc'?'opacity:1':'opacity:0.4')+'" onclick="_setEarnHourBtn(&quot;amc&quot;)">AMC</button>'+
          '<button id="earn-hour-unk" class="btn btn-secondary" style="flex:1;font-size:11px;'+(eff.hour==null?'opacity:1':'opacity:0.4')+'" onclick="_setEarnHourBtn(null)">Unknown</button>'+
        '</div>'+
        '<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-top:4px">BMO = Before Market Open &nbsp;·&nbsp; AMC = After Market Close</div>'+
      '</div>'+
      (existingOverride?
        '<div style="margin-bottom:10px">'+
          '<button class="btn btn-secondary" style="font-size:10px;color:var(--warn)" onclick="_clearEarningsOverride()">Clear override — revert to estimate</button>'+
        '</div>':'')+
      (entry.source==='manual'?
        '<div style="margin-bottom:10px">'+
          '<button class="btn btn-secondary" style="font-size:10px;color:var(--warn)" onclick="deleteManualEarningsDate(&quot;'+ticker+'&quot;,'+idx+');_closeEarningsOverrideModal();">Delete this manually-added date</button>'+
        '</div>':'')+
      '<div style="display:flex;gap:8px">'+
        '<button class="btn btn-secondary btn-sm" onclick="_closeEarningsOverrideModal()">Cancel</button>'+
        '<button class="btn btn-primary btn-sm" onclick="_saveEarningsOverride()">Save Override</button>'+
      '</div>'+
    '</div>';

  // Store selected hour in a data attr on the modal for easy retrieval
  el.dataset.hour=(_confHour!=null?_confHour:(eff.hour!=null?eff.hour:''));
  // Pre-fill date input: confirmed > existing override > estimate
  const _preFillDate=existingOverride?.date||_confDateStr||entry.date;
  const _preFillHour=existingOverride?.hour||_confHour||eff.hour;
  const _dateInput=el.querySelector('#earn-override-date');
  if(_dateInput)_dateInput.value=_preFillDate;
  if(_preFillHour){
    setTimeout(()=>_setEarnHourBtn(_preFillHour),50);
  }
  el.classList.add('open');
}

function _acceptConfirmedDate(){
  // Accept the auto-confirmed date and hour as the override
  const ticker=_overrideModalTicker;const idx=_overrideModalIdx;
  if(!ticker||idx==null)return;
  const _confCache=S.get('earnings_confirmed_'+ticker)||[];
  const entries=_getEarningsWithOverrides(ticker);
  const entry=entries[idx];
  if(!entry)return;
  const _confEntry=_confCache.find(c=>Math.abs(new Date(c.date)-new Date(entry.date))<26*86400000);
  if(!_confEntry){toast('No confirmed date found');return;}
  const cache=S.get('earnings_hist_'+ticker);
  if(!cache?.data){_closeEarningsOverrideModal();return;}
  const data=[...cache.data];
  data[idx]={...data[idx],override:{date:_confEntry.date,hour:_confEntry.hour||null,addedTs:nowPT(),acceptedFromConfirmed:true}};
  S.set('earnings_hist_'+ticker,{...cache,data});
  _closeEarningsOverrideModal();
  toast('Confirmed date accepted: '+_confEntry.date+(_confEntry.hour?' '+_confEntry.hour.toUpperCase():''));
  if(currentTicker===ticker)restoreTickerFromCache(ticker);
}

function _setEarnHourBtn(val){
  const el=document.getElementById('earn-override-modal');
  if(!el)return;
  el.dataset.hour=val!=null?val:'';
  ['bmo','amc','unk'].forEach(k=>{
    const btn=document.getElementById('earn-hour-'+k);
    if(btn)btn.style.opacity=(
      (k==='bmo'&&val==='bmo')||(k==='amc'&&val==='amc')||(k==='unk'&&val==null)
    )?'1':'0.4';
  });
}

function _closeEarningsOverrideModal(){
  _overrideModalTicker=null;_overrideModalIdx=null;
  document.getElementById('earn-override-modal')?.classList.remove('open');
}

function _saveEarningsOverride(){
  const ticker=_overrideModalTicker;const idx=_overrideModalIdx;
  if(!ticker||idx==null){_closeEarningsOverrideModal();return;}
  const dateEl=document.getElementById('earn-override-date');
  const el=document.getElementById('earn-override-modal');
  const dateVal=dateEl?.value;
  if(!dateVal){toast('Please enter a date');return;}
  const hourRaw=el?.dataset.hour||'';
  const hour=hourRaw==='bmo'?'bmo':hourRaw==='amc'?'amc':null;

  const cache=S.get('earnings_hist_'+ticker);
  if(!cache?.data){_closeEarningsOverrideModal();return;}
  const data=[...cache.data];
  data[idx]={...data[idx],override:{date:dateVal,hour,addedTs:nowPT()}};
  S.set('earnings_hist_'+ticker,{...cache,data});
  _closeEarningsOverrideModal();
  toast('Earnings date override saved');
  // Re-render ticker to pick up new override
  if(currentTicker===ticker)restoreTickerFromCache(ticker);
}

function _clearEarningsOverride(){
  const ticker=_overrideModalTicker;const idx=_overrideModalIdx;
  if(!ticker||idx==null){_closeEarningsOverrideModal();return;}
  const cache=S.get('earnings_hist_'+ticker);
  if(!cache?.data){_closeEarningsOverrideModal();return;}
  const data=[...cache.data];
  const {override,...rest}=data[idx];
  data[idx]=rest;
  S.set('earnings_hist_'+ticker,{...cache,data});
  _closeEarningsOverrideModal();
  toast('Override cleared — reverted to estimate');
  if(currentTicker===ticker)restoreTickerFromCache(ticker);
}

// Computes per-earnings-event price reaction data: reaction day return,
// pre-day and follow-through-day returns, and each vs. the S&P equivalent
// (excess return). Extracted from _computeEarningsPatternSummary so this
// raw per-event data can be reused elsewhere (e.g. the Earnings tab's Recent
// view) without duplicating the computation -- only _computeEarningsPatternSummary
// itself (the ticker page's relative-performance card) turns this into HTML.
function _computeEarningsReactionEvents(hist2y,hist2ySP,earningsHistory){
  if(!earningsHistory?.length||!hist2y?.closes?.length)return null;

  // Build date-keyed price maps for stock and S&P
  const _toDate=d=>d instanceof Date?d:new Date(d*1000);
  const stockMap={},spMap={};
  hist2y.timestamps.forEach((d,i)=>{
    if(hist2y.closes[i]!=null)stockMap[_toDate(d).toISOString().split('T')[0]]=hist2y.closes[i];
  });
  if(hist2ySP){
    hist2ySP.timestamps.forEach((d,i)=>{
      if(hist2ySP.closes[i]!=null)spMap[_toDate(d).toISOString().split('T')[0]]=hist2ySP.closes[i];
    });
  }
  const allDates=Object.keys(stockMap).sort();

  // For each past earnings date, compute moves
  const events=[];
  earningsHistory.forEach(e=>{
    if(typeof currentTicker!=='undefined'&&typeof _earningsHistoryIsUsable==='function'&&!_earningsHistoryIsUsable(currentTicker,e))return;
    const eDate=e.date;
    if(!eDate||!stockMap[eDate])return;
    const idx=allDates.indexOf(eDate);
    if(idx<5)return; // not enough prior data

    const hour=e.hour||'';
    const isAMC=hour==='amc';

    // Daily return helper: pct change from closeA to closeB
    const dr=(a,b)=>(a&&b&&a>0)?((b-a)/a*100):null;

    // Price lookups around earnings date
    const p_m2=stockMap[allDates[idx-2]]; const sp_m2=spMap[allDates[idx-2]];
    const p_m1=stockMap[allDates[idx-1]]; const sp_m1=spMap[allDates[idx-1]];
    const p_0=stockMap[eDate];            const sp_0=spMap[eDate];
    const p_p1=stockMap[allDates[idx+1]]; const sp_p1=spMap[allDates[idx+1]];
    const p_p2=stockMap[allDates[idx+2]]; const sp_p2=spMap[allDates[idx+2]];

    if(!p_m1)return;

    // ── AMC (announced after close on D) ─────────────────────────────────────
    // Pre-session:  D return   (trading on announcement day before news released)
    // Reaction:     D+1 return (market digests earnings -- primary reaction day)
    // Post:         D+2 return (follow-through)
    //
    // ── BMO (announced before open on D) ─────────────────────────────────────
    // Pre-session:  D-1 return (pre-earnings drift day)
    // Reaction:     D return   (market opens knowing results -- primary reaction day)
    // Post:         D+1 return (follow-through)

    let preDayRet,preDaySPRet,reactionPct,spReactionPct,postDayRet,postDaySPRet;

    if(isAMC){
      preDayRet=dr(p_m1,p_0);    preDaySPRet=dr(sp_m1,sp_0);
      reactionPct=dr(p_0,p_p1);  spReactionPct=dr(sp_0,sp_p1);
      postDayRet=dr(p_p1,p_p2);  postDaySPRet=dr(sp_p1,sp_p2);
    }else{
      // BMO or unknown -- reaction on D
      preDayRet=dr(p_m2,p_m1);   preDaySPRet=dr(sp_m2,sp_m1);
      reactionPct=dr(p_m1,p_0);  spReactionPct=dr(sp_m1,sp_0);
      postDayRet=dr(p_0,p_p1);   postDaySPRet=dr(sp_0,sp_p1);
    }

    const excessReaction=reactionPct!=null&&spReactionPct!=null?reactionPct-spReactionPct:null;
    const excessPre=preDayRet!=null&&preDaySPRet!=null?preDayRet-preDaySPRet:null;
    const excessPost=postDayRet!=null&&postDaySPRet!=null?postDayRet-postDaySPRet:null;

    events.push({
      date:eDate,hour,
      // Whether the announcement hour is ACTUALLY known, vs. an unknown
      // hour silently defaulting to the BMO reaction-day convention above
      // ("BMO or unknown -- reaction on D"). A genuinely AMC report
      // treated as BMO reads the wrong day as the reaction day, which can
      // flip its measured direction entirely -- downstream aggregates
      // should exclude these from averaged reaction stats rather than
      // quietly blending them in as if the hour were confirmed.
      hourKnown:!!hour,
      reactionPct,spReactionPct,excessReaction,
      preDayRet,excessPre,
      postDayRet,excessPost,
      preAnnouncementPrice:isAMC?p_0:p_m1, // last close before the announcement (AMC: report date's own close; BMO: prior day's close)
      beat:e.epsActual!=null&&e.epsEstimate!=null?e.epsActual>e.epsEstimate:null,
      isOverride:e.isOverride||false,
      source:e.source||null
    });
  });

  return events.length?events:null;
}

function _computeEarningsPatternSummary(ticker,hist2y,hist2ySP,earningsHistory){
  const events=_computeEarningsReactionEvents(hist2y,hist2ySP,earningsHistory);
  if(!events)return null;

  if(!events.length)return null;

  // Aggregate -- only events with a CONFIRMED announcement hour. An
  // unknown-hour event's reaction day is a guess (defaults to the BMO
  // convention inside _computeEarningsReactionEvents), so including it
  // here could silently mix a wrong-day reading into the averages. Still
  // shown in the raw per-event list below, just excluded from what gets
  // averaged and presented as "how this ticker typically reacts."
  const validReaction=events.filter(e=>e.reactionPct!=null&&e.hourKnown);
  const validExcess=events.filter(e=>e.excessReaction!=null&&e.hourKnown);
  const validPre=events.filter(e=>e.preDayRet!=null&&e.hourKnown);
  const validPost=events.filter(e=>e.postDayRet!=null&&e.hourKnown);

  if(!validReaction.length)return null;

  const avg=arr=>arr.reduce((s,v)=>s+v,0)/arr.length;
  const avgReaction=avg(validReaction.map(e=>e.reactionPct));
  const avgAbsReaction=avg(validReaction.map(e=>Math.abs(e.reactionPct)));
  const avgExcess=validExcess.length?avg(validExcess.map(e=>e.excessReaction)):null;
  const avgPre=validPre.length>=2?avg(validPre.map(e=>e.preDayRet)):null;
  const avgPost=validPost.length>=2?avg(validPost.map(e=>e.postDayRet)):null;
  const upCount=validReaction.filter(e=>e.reactionPct>0).length;
  const n=validReaction.length;

  const fmtPct=v=>(v>=0?'+':'')+v.toFixed(1)+'%';
  const dirText=avgReaction>1?'tends to rally':avgReaction<-1?'tends to fall':'shows mixed reaction';
  const excessText=avgExcess!=null?(avgExcess>1?', outperforming S&P by avg '+fmtPct(avgExcess):avgExcess<-1?', underperforming S&P by avg '+fmtPct(Math.abs(avgExcess)):''):'';
  const preText=avgPre!=null?(avgPre>0.5?' Pre-session typically drifts +'+avgPre.toFixed(1)+'%.':avgPre<-0.5?' Pre-session typically drifts '+avgPre.toFixed(1)+'%.':' Pre-session typically flat.'):'';
  const postText=avgPost!=null?(avgPost>0.5?' Follow-through day avg +'+avgPost.toFixed(1)+'%.':avgPost<-0.5?' Follow-through day avg '+avgPost.toFixed(1)+'%.':''):'';

  // Show all events newest-first in a scrollable area
  const rows=events.slice().reverse().map(e=>{
    const rxCol=e.reactionPct==null?'var(--text3)':e.reactionPct>0?'var(--green)':'var(--red)';
    const preCol=e.preDayRet==null?'var(--text3)':e.preDayRet>0?'var(--green)':'var(--red)';
    const rxStr=e.reactionPct!=null?fmtPct(e.reactionPct):'N/A';
    const exStr=e.excessReaction!=null?' exc '+fmtPct(e.excessReaction):'';
    const preStr=e.preDayRet!=null?fmtPct(e.preDayRet):'';
    const postStr=e.postDayRet!=null?fmtPct(e.postDayRet):'';
    const srcLabel=e.isOverride?'':
      e.source==='manual'?'<span style="color:var(--accent);font-size:8px"> manual</span>':
      e.source==='gap-estimated'?'':
      e.source==='auto-confirmed'?'<span style="color:var(--accent);font-size:8px"> auto</span>':
      '<span style="color:var(--text3);font-size:8px"> ~est</span>';
    const hourLabel=e.hour?' '+e.hour.toUpperCase():' <span style="color:var(--warn)">(hour unknown -- reaction day assumed, excluded from averages)</span>';
    return `<div style="font-family:var(--mono);font-size:10px;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.04)">
      <div style="display:flex;justify-content:space-between">
        <span style="color:var(--text3)">${e.date}${hourLabel}${srcLabel}</span>
        <span style="color:${rxCol};font-weight:600">${rxStr}<span style="font-size:9px;font-weight:400;color:var(--text3)">${exStr}</span></span>
      </div>
      ${preStr||postStr?`<div style="display:flex;gap:16px;padding-left:8px">
        ${preStr?`<span style="color:${preCol};font-size:9px">pre: ${preStr}</span>`:''}
        ${postStr?`<span style="color:var(--text3);font-size:9px">post: ${postStr}</span>`:''}
      </div>`:''}
    </div>`;
  }).join('');

  return `<div style="font-family:var(--mono);font-size:10px;color:var(--text2);line-height:1.6;margin-bottom:8px">
    <strong style="color:var(--text)">${ticker} earnings pattern (${n} events):</strong>
    ${dirText} on reaction day — avg ${fmtPct(avgReaction)} (±${avgAbsReaction.toFixed(1)}% typical)${excessText}. Up ${upCount}/${n} times.${preText}${postText}
  </div>
  <div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:4px">Reaction day · pre-session · follow-through (&#x25CF;=confirmed, ~est=estimated):</div>
  <div style="max-height:180px;overflow-y:auto;">${rows}</div>
  <div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-top:4px">Based on ${n} quarters of daily price data. BMO=reaction on announcement day, AMC=reaction day after. Small sample — use as context, not prediction.</div>`;
}

function renderRelPerfCard(ticker,hist2y,hist2ySP,earningsHistory){
  const earnToggleOpacity=getRelPerfEarningsToggle()?'1':'0.4';
  // Compute earnings pattern summary
  const earningsWithOvr=_getEarningsWithOverrides(ticker);
  const effectiveHistory=earningsWithOvr.map(e=>({..._effectiveEarningsDate(e),gapPct:e.gapPct,direction:e.direction,_idx:earningsWithOvr.indexOf(e)}));
  const earnSummary=_computeEarningsPatternSummary(ticker,_rpTickerSeries(hist2y),hist2ySP,effectiveHistory);

  const _rpSpan=currentRPSpan||'2y';
  const _rpSpanLabel=_rpSpan==='6m'?'6 Months':_rpSpan==='1y'?'1 Year':'2 Years';
  const _rpBtn=(s,lbl)=>'<button class="btn btn-secondary" id="rp-btn-'+s+'" onclick="toggleRPSpan(\''+s+'\')" style="font-size:10px;padding:2px 8px;opacity:'+(s===_rpSpan?'1':'0.4')+'">'+lbl+'</button>';
  const _trActive=getRPTotalReturn();
  const _sp500trAvail=!!S.get('hist2y_sp500tr');
  const _cmpTicker=S.get('rp_compare_'+ticker)||'';
  return `<div class="card">
    <div class="card-title" style="display:flex;justify-content:space-between;align-items:center">
      <span id="rp-title-span"><span class="dot" style="background:var(--accent)"></span>Relative Performance vs S&P 500 (${_rpSpanLabel})</span>
      <button id="rp-earn-btn" class="btn btn-secondary" style="font-size:10px;padding:2px 8px;opacity:${earnToggleOpacity}" onclick="toggleRelPerfEarnings()">Earnings</button>
    </div>
    <div style="display:flex;gap:4px;margin-bottom:4px">
      ${_rpBtn('6m','6M')+_rpBtn('1y','1Y')+_rpBtn('2y','2Y')}
    </div>
    <div style="display:flex;gap:6px;align-items:center;margin-bottom:6px;width:100%">
      <button id="rp-tr-btn" onclick="toggleRPTotalReturn()" style="font-family:var(--mono);font-size:10px;padding:2px 8px;opacity:${_trActive?'1':'0.4'};white-space:nowrap;flex-shrink:0;background:var(--surface3);color:var(--text);border:1px solid var(--border);border-radius:var(--radius);cursor:pointer" title="${_sp500trAvail?'Toggle total return (dividends reinvested)':'Total return data loads on next refresh'}">Total Return</button>
      <button id="rp-cmp-btn" onclick="_openRPCompareMenu(this)" style="font-family:var(--mono);font-size:10px;background:var(--surface2);color:var(--text2);border:1px solid var(--border);border-radius:4px;padding:2px 8px;flex:1;width:0;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer">${_cmpTicker?'Compare: '+_cmpTicker+' ▾':'+ Compare ▾'}</button>
    </div>
    <div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:6px" id="rp-subtitle">Both lines indexed to 100 at start of window. Stock line above S&amp;P line = outperforming.${_trActive?' Dividends reinvested (total return).':''}</div>
    <div class="chart-wrap" style="height:200px"><canvas id="rp-chart"></canvas></div>
    <div id="rp-legend" style="display:flex;gap:12px;flex-wrap:wrap;margin-top:6px">
      <div style="display:flex;align-items:center;gap:4px"><span style="display:inline-block;width:12px;height:2px;background:var(--accent)"></span><span data-rp-label="ticker" style="font-family:var(--mono);font-size:9px;color:var(--text3)">${ticker}${_trActive?' (TR)':''}</span></div>
      <div style="display:flex;align-items:center;gap:4px"><span style="display:inline-block;width:12px;height:2px;background:#8b8fa8"></span><span data-rp-label="sp500" style="font-family:var(--mono);font-size:9px;color:var(--text3)">S&P 500${_trActive?' (TR)':''}</span></div>
      <div id="rp-cmp-legend" style="display:${_cmpTicker?'flex':'none'};align-items:center;gap:4px"><span style="display:inline-block;width:12px;height:2px;background:#ffd32a"></span><span data-rp-label="compare" style="font-family:var(--mono);font-size:9px;color:var(--text3)">${_cmpTicker}${_trActive?' (TR)':''}</span></div>
      ${earningsWithOvr?.length?'<div style="display:flex;align-items:center;gap:4px"><span style="display:inline-block;width:2px;height:12px;background:rgba(255,165,2,0.75)"></span><span style="font-family:var(--mono);font-size:9px;color:var(--text3)">Solid=confirmed · Dashed=estimated · Teal=overridden</span></div>':''}
    </div>
    ${earnSummary?`<div style="margin-top:10px;border-top:1px solid var(--border);padding-top:8px">${earnSummary}</div>`:''}
    ${(()=>{
      const showAddPrompt=_hasLikelyMissingEarningsQuarter(ticker,hist2y);
      if(!earningsWithOvr.length&&!showAddPrompt)return'';
      const addBtn=showAddPrompt?'<button onclick="openAddEarningsDateModal(&quot;'+ticker+'&quot;)" style="font-family:var(--mono);font-size:9px;background:none;border:1px solid var(--accent);border-radius:4px;color:var(--accent);padding:2px 6px;cursor:pointer;white-space:nowrap;margin-left:6px">+ Add</button>':'';
      const rowsHtml=earningsWithOvr.length?'<div style="max-height:200px;overflow-y:auto">'+
        earningsWithOvr.slice().reverse().map((e,ri)=>{
          const idx=earningsWithOvr.length-1-ri;
          const eff=_effectiveEarningsDate(e);
          const hasOvr=!!e.override;
          const srcLabel=hasOvr?'<span style="color:var(--accent);font-size:8px">overridden</span>':
            e.source==='manual'?'<span style="color:var(--accent);font-size:8px">manually added</span>':
            e.source==='gap-estimated'?'<span style="color:var(--warn);font-size:8px">gap-estimated</span>':
            e.source==='auto-confirmed'?'<span style="color:var(--accent);font-size:8px">auto-confirmed</span>':
            '<span style="color:var(--text3);font-size:8px">time-estimated</span>';
          const hourLabel=eff.hour==='bmo'?' BMO':eff.hour==='amc'?' AMC':'';
          const estRef=hasOvr?'<span style="color:var(--text3);font-size:8px;text-decoration:line-through">'+e.date+'</span> ':'';
          return '<div style="display:flex;justify-content:space-between;align-items:center;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.04)">'+
            '<div style="font-family:var(--mono);font-size:10px">'+
              estRef+'<span style="color:'+(hasOvr?'var(--accent)':'var(--text2)')+'">'+eff.date+hourLabel+'</span> '+srcLabel+
            '</div>'+
            '<button onclick="openEarningsOverrideModal(&quot;'+ticker+'&quot;,'+idx+')" style="font-family:var(--mono);font-size:9px;background:none;border:1px solid var(--border);border-radius:4px;color:var(--text3);padding:2px 6px;cursor:pointer">'+
              (hasOvr?'Edit':'Override')+
            '</button>'+
          '</div>';
        }).join('')+
      '</div>':'<div style="font-family:var(--mono);font-size:10px;color:var(--text3)">No earnings dates on record yet for this ticker.</div>';
      return '<div style="margin-top:8px;border-top:1px solid var(--border);padding-top:8px">'+
        '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">'+
          '<div style="font-family:var(--mono);font-size:9px;color:var(--text3)">EARNINGS DATES — tap to override any estimated date with the actual date</div>'+
          addBtn+
        '</div>'+
        (showAddPrompt?'<div style="font-family:var(--mono);font-size:9px;color:var(--text3);margin-bottom:6px;line-height:1.5">A stretch of this history has no tracked earnings date -- common for a recently spun-off or newly listed company. Tap + Add if you know an actual date.</div>':'')+
        rowsHtml+
      '</div>';
    })()}
  </div>`;
}

function renderRelPerfChart(ticker,hist2y,hist2ySP,earningsHistory,span,cmpSeries){
  const ctx=document.getElementById('rp-chart')?.getContext('2d');
  if(!ctx)return;

  // Compute cutoff date from span param (default 2Y)
  const _span=span||currentRPSpan||'2y';
  const cutoffDays=_span==='6m'?183:_span==='1y'?365:730;
  const cutoff=new Date(Date.now()-cutoffDays*86400000);

  // Align series by date -- find common date range
  const stockDates=hist2y.timestamps
    .map((d,i)=>({d:_tkDateStr(d),i}))
    .filter(({d})=>d&&new Date(d+'T00:00:00Z')>=cutoff)
    .map(({d})=>d);
  const _stockFiltered=hist2y.timestamps
    .map((d,i)=>({d:_tkDateStr(d),c:hist2y.closes[i]}))
    .filter(({d})=>d&&new Date(d+'T00:00:00Z')>=cutoff);
  const _spFiltered=hist2ySP.timestamps
    .map((d,i)=>({d:_tkDateStr(d),c:hist2ySP.closes[i]}))
    .filter(({d})=>d&&new Date(d+'T00:00:00Z')>=cutoff);

  const stockMap={};_stockFiltered.forEach(({d,c})=>{if(c!=null)stockMap[d]=c;});
  const spMap={};_spFiltered.forEach(({d,c})=>{if(c!=null)spMap[d]=c;});

  // Build comparison ticker map if provided
  let cmpMap=null;
  if(cmpSeries&&cmpSeries.timestamps&&cmpSeries.closes){
    cmpMap={};
    cmpSeries.timestamps
      .map((d,i)=>({d:_tkDateStr(d),c:cmpSeries.closes[i]}))
      .filter(({d})=>d&&new Date(d+'T00:00:00Z')>=cutoff)
      .forEach(({d,c})=>{if(c!=null)cmpMap[d]=c;});
  }

  const _spanDays={'6m':183,'1y':365,'2y':730}[span||'2y']||730;
  const _cutoff=new Date(Date.now()-_spanDays*86400000).toISOString().split('T')[0];

  // Common dates: stock + S&P required; comparison allowed to have gaps
  const commonDates=stockDates.filter(d=>stockMap[d]!=null&&spMap[d]!=null&&d>=_cutoff).sort();
  if(commonDates.length<10)return;

  const base=commonDates[0];
  const stockBase=stockMap[base];
  const spBase=spMap[base];
  // For comparison, find first date where both stock and comparison have data
  const cmpBase=cmpMap?commonDates.find(d=>cmpMap[d]!=null):null;
  const cmpBaseVal=cmpBase?cmpMap[cmpBase]:null;

  const stockNorm=commonDates.map(d=>Math.round(stockMap[d]/stockBase*10000)/100);
  const spNorm=commonDates.map(d=>Math.round(spMap[d]/spBase*10000)/100);
  // Comparison: normalize to 100 at same base date as stock; null where data missing
  const cmpNorm=cmpMap&&cmpBaseVal
    ?commonDates.map(d=>cmpMap[d]!=null?Math.round(cmpMap[d]/cmpBaseVal*10000)/100:null)
    :null;

  const labels=commonDates.map(d=>{
    const dt=new Date(d+'T12:00:00Z');
    return dt.toLocaleDateString('en-US',{month:'short',day:'numeric'});
  });

  // Earnings vertical line annotations
  const showEarnings=getRelPerfEarningsToggle();
  // Build effective earnings map using overrides where available. Gated
  // only on the toggle, not on earningsHistory (Yahoo's own earnings-
  // history module) -- that's a separate dataset from this app's own
  // tracked earnings_hist_<ticker> cache (_getEarningsWithOverrides),
  // which is the authoritative source here and is what manually-added
  // dates land in. Previously this whole block was gated on
  // earningsHistory?.length, so a ticker with thin/empty Yahoo history
  // (a recent spinoff, for example) would never draw anything at all --
  // including a manually-added date -- since the app's own cache was
  // never even reached.
  const earningsDateMap=new Map();
  if(showEarnings){
    const _withOvr=_getEarningsWithOverrides(ticker);
    const _earnSource=_withOvr.length?_withOvr:(earningsHistory||[]);
    _earnSource.forEach(e=>{
      const eff=_withOvr.length?_effectiveEarningsDate(e):e;
      if(eff.date&&_earningsHistoryIsUsable(ticker,e))earningsDateMap.set(eff.date,eff);
    });
  }

  if(window._rpChart)window._rpChart.destroy();

  // Custom plugin for vertical earnings lines and baseline
  const earningsPlugin={
    id:'rpAnnotations',
    afterDraw(chart){
      const c=chart.ctx,xs=chart.scales.x,ys=chart.scales.y;
      // Baseline at 100
      const y100=ys.getPixelForValue(100);
      c.save();
      c.setLineDash([4,3]);
      c.lineWidth=1;
      c.strokeStyle='rgba(255,255,255,0.15)';
      c.beginPath();c.moveTo(xs.left,y100);c.lineTo(xs.right,y100);c.stroke();
      c.setLineDash([]);
      // Earnings vertical lines: solid teal = manual override, solid amber =
      // auto-confirmed (real Finnhub date), dashed amber = gap-estimated
      // (heuristic -- a nearby price gap, not a verified date), dashed gray
      // = time-estimated (pure calendar-cadence guess, least certain)
      if(earningsDateMap.size>0){
        commonDates.forEach((d,i)=>{
          if(!earningsDateMap.has(d))return;
          const ev=earningsDateMap.get(d);
          const xPx=xs.getPixelForValue(i);
          const isOverride=!!ev.isOverride;
          const isAutoConfirmed=ev.source==='auto-confirmed';
          const isGapEstimated=ev.source==='gap-estimated';
          // Manually-added dates (see openAddEarningsDateModal) belong with
          // "overridden" (teal), not "auto-confirmed" (gold) -- both
          // represent the person directly asserting a date, versus the
          // system's own algorithmic guess or automatic confirmation over
          // time. Solid-vs-dashed (certainty) and teal-vs-gold (who
          // asserted it: person vs algorithm) are two separate questions;
          // this was previously conflating them.
          const isManual=ev.source==='manual';
          const isPersonAsserted=isOverride||isManual;
          c.strokeStyle=isPersonAsserted?'rgba(0,212,170,0.85)':(isAutoConfirmed||isGapEstimated)?'rgba(255,165,2,0.75)':'rgba(139,143,168,0.5)';
          c.lineWidth=isPersonAsserted?2:isAutoConfirmed?1.5:1;
          c.setLineDash(isPersonAsserted||isAutoConfirmed?[]:[4,3]);
          c.beginPath();c.moveTo(xPx,ys.top);c.lineTo(xPx,ys.bottom);c.stroke();
          c.setLineDash([]);
        });
      }
      c.restore();
    }
  };

  window._rpChart=new Chart(ctx,{
    type:'line',
    data:{
      labels,
      datasets:[
        {label:ticker,data:stockNorm,borderColor:'#00d4aa',borderWidth:2,pointRadius:0,tension:0.2,fill:false},
        {label:'S&P 500',data:spNorm,borderColor:'#8b8fa8',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false,borderDash:[3,2]},
        ...(cmpNorm?[{label:cmpSeries.ticker,data:cmpNorm,borderColor:'#ffd32a',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false,spanGaps:false}]:[])
      ]
    },
    options:{
      responsive:true,maintainAspectRatio:false,
      interaction:{mode:'index',intersect:false},
      plugins:{
        legend:{display:false},
        tooltip:{
          callbacks:{
            label:ctx=>`${ctx.dataset.label}: ${ctx.parsed.y.toFixed(1)} (${(ctx.parsed.y-100).toFixed(1)}%)`
          }
        }
      },
      scales:{
        x:{ticks:{color:'#555870',font:{size:9},maxTicksLimit:8},grid:{color:'#2a2e38'}},
        y:{ticks:{color:'#555870',font:{size:9},callback:v=>v.toFixed(0)},grid:{color:'#2a2e38'}}
      }
    },
    plugins:[earningsPlugin]
  });
}

function _initRelPerfChart(ticker,hist2y,hist2ySP,earningsHistory,span){
  if(!hist2y||!hist2ySP)return;
  // Load comparison series from cache if a comparison ticker is saved
  const cmpTicker=S.get('rp_compare_'+ticker)||'';
  let cmpData=null;
  if(cmpTicker){
    const cmpC=S.get('hist2y_'+cmpTicker);
    if(cmpC&&cmpC.closes&&cmpC.closes.length>=2){
      const useTR=getRPTotalReturn();
      const cmpCloses=useTR&&cmpC.adjcloses?cmpC.adjcloses:cmpC.closes;
      cmpData={ticker:cmpTicker,timestamps:cmpC.timestamps,closes:cmpCloses};
    }
  }
  renderRelPerfChart(ticker,_rpTickerSeries(hist2y),hist2ySP,earningsHistory,span||'2y',cmpData);
}

function renderVolChart(hist6m,hist1y,hist2y,span,avgVol20){
  const ctx=document.getElementById('vol-chart')?.getContext('2d');
  if(!ctx)return;

  // Select the right data source based on span
  let vols=null,labels=null;
  if(span==='2y'&&hist2y?.volumes?.length){
    vols=hist2y.volumes;
    labels=hist2y.timestamps.map(d=>{
      if(!(d instanceof Date))d=new Date(d*1000);
      return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
    });
  }else if(span==='1y'&&hist1y?.volumes?.length){
    vols=hist1y.volumes;
    labels=hist1y.timestamps.map(d=>{
      if(!(d instanceof Date))d=new Date(typeof d==='number'&&d<1e10?d*1000:d);
      return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
    });
  }else if((span==='3m'||span==='1m')&&hist6m?.volumes?.length){
    // 1M/3M -- both fit comfortably within hist6m's 126-day window, so no
    // separately pre-built object is needed, just a shorter slice of it.
    // Previously these two spans had no explicit branch at all and fell
    // through to the plain "else" below, which always sliced 126 days
    // regardless of what was actually requested -- a real, silent bug,
    // not just a missing feature.
    const n=span==='3m'?63:21;
    vols=hist6m.volumes.slice(-n);
    labels=hist6m.timestamps.slice(-n).map(d=>{
      if(d instanceof Date)return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
      const ms=typeof d==='number'&&d<1e10?d*1000:d;
      return new Date(ms).toLocaleDateString('en-US',{month:'short',day:'numeric'});
    });
  }else if(hist6m?.volumes?.length){
    // 6M -- use last 126 bars
    vols=hist6m.volumes.slice(-126);
    labels=hist6m.timestamps.slice(-126).map(d=>{
      // timestamps may be Date objects (live fetch) or Unix seconds (from cache)
      if(d instanceof Date)return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
      const ms=typeof d==='number'&&d<1e10?d*1000:d; // seconds vs ms detection
      return new Date(ms).toLocaleDateString('en-US',{month:'short',day:'numeric'});
    });
  }
  if(!vols||!vols.length)return;

  // Compute 20-day rolling average for overlay
  const avgLine=vols.map((_,i)=>{
    if(i<1)return null;
    const win=vols.slice(Math.max(0,i-19),i+1).filter(v=>v>0);
    return win.length?win.reduce((s,v)=>s+v,0)/win.length:null;
  });

  // Color bars: high volume (>1.5× avg) = teal accent, normal = muted
  const volThreshold=avgVol20||avgLine[avgLine.length-1]||0;
  const barColors=vols.map((v,i)=>{
    const localAvg=avgLine[i]||volThreshold;
    return v>localAvg*1.5?'rgba(0,212,170,0.7)':'rgba(139,143,168,0.35)';
  });

  if(window._volChart)window._volChart.destroy();
  window._volChart=new Chart(ctx,{
    type:'bar',
    data:{
      labels,
      datasets:[
        {label:'Volume',data:vols,backgroundColor:barColors,borderWidth:0,barPercentage:0.8,categoryPercentage:1},
        {label:'20D Avg',data:avgLine,type:'line',borderColor:'rgba(255,165,2,0.6)',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false}
      ]
    },
    options:{
      responsive:true,maintainAspectRatio:false,
      interaction:{mode:'index',intersect:false},
      plugins:{
        legend:{display:false},
        tooltip:{callbacks:{
          label:c=>c.dataset.label+': '+fmtVol(c.parsed.y)
        }}
      },
      scales:{
        x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{ticks:{color:'#555870',font:{size:8},callback:v=>fmtVol(v)},grid:{color:'#2a2e38'}}
      }
    }
  });
}

function renderHVRChart(ticker,span,preloadedHist2y){
  const ctx=document.getElementById('hvr-chart')?.getContext('2d');
  if(!ctx)return;
  if(window._hvrChart){window._hvrChart.destroy();window._hvrChart=null;}

  const series=computeHVRSeries(ticker,preloadedHist2y);
  if(!series||!series.values.length)return;

  // Slice to match span -- HVR's own lookback is already computed over
  // the full cache inside computeHVRSeries, so extending this ternary is
  // all that's needed; unlike BB/RSI/Volume, no buffering fix required.
  const n=span==='2y'?series.values.length:span==='1y'?252:span==='3m'?63:span==='1m'?21:126;
  const start=Math.max(0,series.values.length-n);
  const vals=series.values.slice(start);
  const tss=series.timestamps.slice(start);

  if(!vals.length)return;

  const labels=tss.map(d=>{
    const ms=typeof d==='number'&&d<1e10?d*1000:d;
    return new Date(ms).toLocaleDateString('en-US',{month:'short',day:'numeric'});
  });

  // Color each point by zone
  const pointColors=vals.map(v=>v>=70?'rgba(255,82,82,0.8)':v>=50?'rgba(255,165,2,0.8)':v>=30?'rgba(255,165,2,0.4)':'rgba(0,212,170,0.6)');

  // Zone fill plugin -- colored background bands
  const zoneFillPlugin={
    id:'hvrZones',
    beforeDraw(chart){
      const{ctx:c,chartArea:{top,bottom,left,right},scales:{y}}=chart;
      const zones=[
        {from:70,to:100,color:'rgba(255,82,82,0.08)'},
        {from:50,to:70,color:'rgba(255,165,2,0.07)'},
        {from:30,to:50,color:'rgba(255,165,2,0.04)'},
        {from:0,to:30,color:'rgba(0,212,170,0.07)'},
      ];
      zones.forEach(z=>{
        const yTop=y.getPixelForValue(z.to);
        const yBot=y.getPixelForValue(z.from);
        c.fillStyle=z.color;
        c.fillRect(left,yTop,right-left,yBot-yTop);
      });
    }
  };

  window._hvrChart=new Chart(ctx,{
    type:'line',
    plugins:[zoneFillPlugin],
    data:{
      labels,
      datasets:[{
        label:'HVR',
        data:vals,
        borderColor:'rgba(139,143,168,0.9)',
        borderWidth:1.5,
        pointRadius:0,
        tension:0.2,
        fill:false,
        segment:{borderColor:ctx2=>vals[ctx2.p1DataIndex]>=70?'rgba(255,82,82,0.9)':vals[ctx2.p1DataIndex]>=50?'rgba(255,165,2,0.9)':'rgba(139,143,168,0.7)'}
      }]
    },
    options:{
      responsive:true,maintainAspectRatio:false,
      plugins:{
        legend:{display:false},
        tooltip:{callbacks:{label:c=>'HVR: '+c.parsed.y}}
      },
      scales:{
        x:{ticks:{color:'#555870',font:{size:8},maxTicksLimit:6},grid:{display:false}},
        y:{
          min:0,max:100,
          ticks:{color:'#555870',font:{size:8},stepSize:25,callback:v=>v===0||v===50||v===100?v:''},
          grid:{color:'rgba(255,255,255,0.05)'}
        }
      }
    }
  });
}

function renderVPChart(hist1y,currentPrice,w52h,w52l){
  const closes=hist1y.closes.filter(c=>c!==null);
  const volumes=hist1y.volumes.filter((_,i)=>hist1y.closes[i]!==null);
  const{levels:vpLevels,centers,vols:bucketVols}=computeVolumeProfile(closes,volumes,40,5);
  const roundNums=getRoundNumbers(currentPrice);
  const ma50=closes.map((_,i)=>i<49?null:avg(closes.slice(i-49,i+1)));
  const ma200=closes.map((_,i)=>i<199?null:avg(closes.slice(i-199,i+1)));
  const labels=hist1y.timestamps.map(d=>{
    if(!(d instanceof Date))d=new Date(typeof d==='number'&&d<1e10?d*1000:d);
    return d.toLocaleDateString('en-US',{month:'short',day:'numeric'});
  });
  const topVpIdxs=new Set(vpLevels.map(l=>
    centers.reduce((bi,c,i)=>Math.abs(c-l)<Math.abs(centers[bi]-l)?i:bi,0)
  ));
  const maxVol=Math.max(...bucketVols);

  const ctx=document.getElementById('vp-chart')?.getContext('2d');
  if(!ctx)return;
  if(window._vpChart)window._vpChart.destroy();
  if(window._vpVolChart){window._vpVolChart.destroy();window._vpVolChart=null;}

  window._vpChart=new Chart(ctx,{
    type:'line',
    data:{labels,datasets:[
      {data:closes,borderColor:'#4fc3f7',borderWidth:1.5,pointRadius:0,tension:0.2,fill:false},
      {data:ma50,borderColor:'#ff9800',borderWidth:1,pointRadius:0,borderDash:[4,3],fill:false},
      {data:ma200,borderColor:'#7c6af7',borderWidth:1,pointRadius:0,borderDash:[4,3],fill:false}
    ]},
    options:{
      responsive:true,maintainAspectRatio:false,
      // Reserve right side for VP bar overlay + labels
      layout:{padding:{top:14,right:10,left:0,bottom:0}},
      plugins:{legend:{display:false}},
      scales:{
        x:{ticks:{color:'#555870',font:{size:9},maxTicksLimit:6},grid:{color:'#2a2e38'}},
        y:{ticks:{color:'#555870',font:{size:9}},grid:{color:'#2a2e38'}}
      }
    },
    plugins:[{
      id:'vpOverlay',
      afterDraw(chart){
        const c=chart.ctx,xA=chart.scales.x,yA=chart.scales.y;
        const xL=xA.left,xR=xA.right,yT=yA.top,yB=yA.bottom;
        const chartW=xR-xL;
        // VP bars drawn in right 22% of chart area so they don't obscure price data
        const vpBarMaxW=chartW*0.22;
        const vpBarX=xR-vpBarMaxW; // left edge of VP bar zone

        function clampY(y,pad=9){return Math.max(yT+pad,Math.min(yB-pad,y));}
        c.save();

        // ── Draw VP volume bars (aligned to price axis) ──
        // Each bucket is drawn as a horizontal rectangle at the exact pixel
        // position of its center price using yA.getPixelForValue().
        // This guarantees perfect alignment with the left price chart.
        const nBuckets=centers.length;
        if(nBuckets>0&&maxVol>0){
          // Bucket pixel height: distance between adjacent centers in pixels
          const bucketH=nBuckets>1
            ?Math.abs(yA.getPixelForValue(centers[1])-yA.getPixelForValue(centers[0]))
            :8;
          centers.forEach((price,i)=>{
            if(price<yA.min||price>yA.max)return;
            const barW=(bucketVols[i]/maxVol)*vpBarMaxW;
            const barY=yA.getPixelForValue(price)-bucketH/2;
            const isTop=topVpIdxs.has(i);
            c.fillStyle=isTop?'rgba(0,212,170,0.55)':'rgba(60,90,100,0.35)';
            c.fillRect(vpBarX,barY,barW,Math.max(bucketH-1,1));
          });
          // Thin vertical separator line between price chart and VP bars
          c.strokeStyle='rgba(42,46,56,0.8)';c.lineWidth=1;c.setLineDash([]);
          c.beginPath();c.moveTo(vpBarX,yT);c.lineTo(vpBarX,yB);c.stroke();
          // "VOL" label at top of VP bar zone
          c.font='8px DM Mono,monospace';c.fillStyle='rgba(85,88,112,0.9)';
          c.textAlign='center';c.fillText('VOL',vpBarX+vpBarMaxW/2,yT+9);
        }

        // ── VP level lines + labels ──
        c.font='bold 9px DM Mono,monospace';c.textAlign='left';
        vpLevels.forEach(lvl=>{
          if(lvl<yA.min||lvl>yA.max)return;
          const y=yA.getPixelForValue(lvl);
          c.setLineDash([4,4]);c.lineWidth=1.5;c.strokeStyle='rgba(0,212,170,0.8)';
          c.beginPath();c.moveTo(xL,y);c.lineTo(vpBarX-2,y);c.stroke();c.setLineDash([]);
          c.fillStyle='rgba(0,212,170,0.9)';
          c.fillText('S/R '+formatVPLevel(lvl,currentPrice).text,xL+2,clampY(y-3));
        });

        // ── 52W high/low ──
        if(w52h&&w52h>=yA.min&&w52h<=yA.max){
          const y=yA.getPixelForValue(w52h);
          c.setLineDash([6,3]);c.lineWidth=1.2;c.strokeStyle='rgba(255,71,87,0.7)';
          c.beginPath();c.moveTo(xL,y);c.lineTo(vpBarX-2,y);c.stroke();c.setLineDash([]);
          c.fillStyle='rgba(255,71,87,0.9)';c.font='bold 9px DM Mono,monospace';
          c.fillText('52H '+formatVPLevel(w52h,currentPrice).text,xL+2,clampY(y-3));
        }
        if(w52l&&w52l>=yA.min&&w52l<=yA.max){
          const y=yA.getPixelForValue(w52l);
          c.setLineDash([6,3]);c.lineWidth=1.2;c.strokeStyle='rgba(0,200,150,0.7)';
          c.beginPath();c.moveTo(xL,y);c.lineTo(vpBarX-2,y);c.stroke();c.setLineDash([]);
          c.fillStyle='rgba(0,200,150,0.9)';c.font='bold 9px DM Mono,monospace';
          c.fillText('52L '+formatVPLevel(w52l,currentPrice).text,xL+2,clampY(y+10));
        }

        // ── Round numbers (subtle) ──
        c.setLineDash([2,4]);c.lineWidth=0.8;c.strokeStyle='rgba(100,100,120,0.4)';
        roundNums.forEach(rn=>{
          if(rn<yA.min||rn>yA.max)return;
          const y=yA.getPixelForValue(rn);
          c.beginPath();c.moveTo(xL,y);c.lineTo(vpBarX-2,y);c.stroke();
        });
        c.setLineDash([]);

        // ── Current price line (solid blue, clamped label) ──
        if(currentPrice>=yA.min&&currentPrice<=yA.max){
          const y=yA.getPixelForValue(currentPrice);
          c.lineWidth=2;c.strokeStyle='#4fc3f7';
          c.beginPath();c.moveTo(xL,y);c.lineTo(vpBarX-2,y);c.stroke();
          // Label on left side, clamped inside chart
          c.font='bold 9px DM Mono,monospace';c.fillStyle='#4fc3f7';c.textAlign='left';
          c.fillText('NOW $'+currentPrice.toFixed(2),xL+2,clampY(y-3));
        }

        c.restore();
      }
    }]
  });
  // Classification (which bucket a level falls into) stays based on the
  // UNROUNDED prices, exactly as before -- only how each chosen level gets
  // DISPLAYED changes (formatVPLevel, helpers.js). Mixing rounded-for-display
  // values into this comparison would reintroduce the same class of bug.
  const vpBelow=vpLevels.filter(l=>l<=currentPrice);const vpAbove=vpLevels.filter(l=>l>currentPrice);
  const ns=vpBelow.length?Math.max(...vpBelow):null;const nr=vpAbove.length?Math.min(...vpAbove):null;
  let analysis='Volume Profile shows where the most shares traded over the past year. High-volume zones act as support (from above) and resistance (from below).\n';
  if(ns!=null){
    const fmt=formatVPLevel(ns,currentPrice);
    if(fmt.atCurrent)analysis+=`\nNearest VP support: at current price (${fmt.text}).\n`;
    else{const pct=((currentPrice-ns)/currentPrice*100).toFixed(1);analysis+=`\nNearest VP support: ${fmt.text} (${pct}% below). Selling puts above this level aligns with natural market maker buying.\n`;}
  }
  if(nr!=null){
    const fmt=formatVPLevel(nr,currentPrice);
    if(fmt.atCurrent)analysis+=`\nNearest VP resistance: at current price (${fmt.text}).\n`;
    else{const pct=((nr-currentPrice)/currentPrice*100).toFixed(1);analysis+=`\nNearest VP resistance: ${fmt.text} (${pct}% above). For covered calls, selling just below this uses natural resistance as a buffer.\n`;}
  }
  analysis+='\nBlue line = current price. Teal = VP levels. Orange dashed = 50d MA. Purple dashed = 200d MA.\nRight panel: horizontal volume bars. Teal = highest-volume zones (strongest S/R).';
  const vpEl=document.getElementById('vp-analysis');if(vpEl)vpEl.innerHTML=`<div class="commentary" style="margin-top:8px">${analysis}</div>`;
}

async function refreshSingleTicker(){
  const t=document.getElementById('ticker-select').value;
  if(!t){toast('Select a ticker first');return;}
  if(!navigator.onLine&&!offlineMode){toast('Offline -- cached data unchanged',3000);return;}
  if(offlineMode){toast('Offline mode -- disable in Settings to fetch',3000);return;}
  if(!FINNHUB_KEY&&!WORKER_URL){toast('Add a Finnhub key or set your Server Address in Settings');return;}
  const btn=document.getElementById('single-refresh-btn');
  const bar=document.getElementById('single-refresh-bar');
  const label=document.getElementById('single-refresh-label');
  const prog=document.getElementById('single-refresh-progress');
  btn.disabled=true;prog.style.display='block';
  const setP=(pct,msg)=>{bar.style.width=pct+'%';label.textContent=msg;};
  try{
    // Step 1: Core ticker data
    setP(10,'Fetching '+t+' quote & metrics...');
    const _fetchUpgrades=S.get('fetch_upgrades_enabled')==='true';
    // Finnhub: only earnings calendar + news/recommendations. Historical earnings
    // and upgrades handled as noted below.
    let _rUpgradesErr=null;
    // Same 403-for-unsupported-security-type guard as loadTicker/prefetch.js
    // -- a mutual fund genuinely has no earnings calendar, and that should
    // degrade gracefully rather than aborting the whole refresh before it
    // even reaches the quote/history steps below.
    const earnings=await _tkTimeout(fh(`/calendar/earnings?symbol=${t}&from=${fmtDate(addDays(new Date(),-740))}&to=${fmtDate(addDays(new Date(),180))}`),10000,'earnings').catch(e=>{console.warn('earnings calendar failed:',t,e?.message);return null;});
    let upgrades=null,priceTargetS=null;
    if(_fetchUpgrades){
      try{upgrades=await _tkTimeout(fh(`/stock/upgrade-downgrade?symbol=${t}&from=${fmtDate(addDays(new Date(),-90))}`),8000,'upgrades');}catch(e){_rUpgradesErr=e?.message||'failed';}
    }
    // Build snap from Yahoo /quote. Fetched concurrently with 2Y history
    // (rather than waiting for Step 3 below) specifically so the
    // once-daily-NAV fallback has data to fall back to right away -- same
    // pattern and reasoning as loadTicker.
    setP(20,'Fetching '+t+' Yahoo quote...');
    let ah,_rh2;
    [ah,_rh2]=await Promise.all([
      _tkTimeout(fetchAfterHoursPrice(t),10000,'quote').catch(e=>{console.warn('quote failed:',t,e?.message);return null;}),
      _tkTimeout(yahooHistory(t,'2y','1d'),15000,'hist2y').catch(e=>{console.warn('hist2y failed:',t,e?.message);return null;})
    ]);
    if(!ah)ah={};
    let _rPrice=ah.price,_rPrev=ah.prevClose;
    if(_rPrice==null&&_rh2?.closes?.length){
      const _validCloses=_rh2.closes.filter(c=>c!=null&&c>0);
      if(_validCloses.length){
        _rPrice=_validCloses[_validCloses.length-1];
        _rPrev=_validCloses.length>=2?_validCloses[_validCloses.length-2]:_rPrice;
      }
    }
    if(_rPrice==null)throw new Error('No data available for '+t);
    _rPrev=_rPrev||_rPrice;
    const _rEarnRes=_resolveUpcomingEarnings(t,earnings?.earningsCalendar); // provider date, or the user's correction
    const _rPrevSnap=S.get('snap_'+t);
    const _rPmFields=_resolvePostMarketFields(ah,_rPrevSnap);
    const snap={
      ticker:t,name:ah.name||_rPrevSnap?.name||t, // preserve a good cached name over a one-off fetch that came back without one -- see loadTicker for the same reasoning
      price:_rPrice,prevClose:_rPrev,
      change:_rPrice-_rPrev,changePct:((_rPrice-_rPrev)/_rPrev*100),
      high:ah.high||null,low:ah.low||null,
      marketCap:ah.marketCap||null,
      peRatio:ah.peRatio||null,
      peForward:ah.forwardPE||null,
      epsTTM:ah.trailingEps||null,
      dividendYield:_normalizeDividendYield(ah.dividendYield),
      marketState:_rPmFields.marketState,
      intradayVolume:ah.intradayVolume||null,
      postMarketPrice:_rPmFields.postMarketPrice,
      postMarketChange:_rPmFields.postMarketChange,
      postMarketChangePct:_rPmFields.postMarketChangePct,
      postMarketAsOf:_rPmFields.postMarketAsOf,
      ..._earningsSnapFields(_rEarnRes),
      // Same quoteSummary-preservation reasoning as loadTicker -- see there
      // for the full explanation. Seeded from the previous snap so a
      // quoteSummary failure this run doesn't wipe these fields via the
      // unconditional save below.
      sector:_rPrevSnap?.sector??null,industry:_rPrevSnap?.industry??null,
      beta:_rPrevSnap?.beta??null,pegRatio:_rPrevSnap?.pegRatio??null,
      evToEbitda:_rPrevSnap?.evToEbitda??null,totalAssets:_rPrevSnap?.totalAssets??null,
      shortPctFloat:_rPrevSnap?.shortPctFloat??null,shortRatioYahoo:_rPrevSnap?.shortRatioYahoo??null,
      ptMean:_rPrevSnap?.ptMean??null,ptHigh:_rPrevSnap?.ptHigh??null,ptLow:_rPrevSnap?.ptLow??null,ptAnalysts:_rPrevSnap?.ptAnalysts??null,
      earningsTrend:_rPrevSnap?.earningsTrend??null,recTrend:_rPrevSnap?.recTrend??null,earningsHistoryYahoo:_rPrevSnap?.earningsHistoryYahoo??null,
      revenueGrowthYahoo:_rPrevSnap?.revenueGrowthYahoo??null,operatingMarginsYahoo:_rPrevSnap?.operatingMarginsYahoo??null,fcfMarginYahoo:_rPrevSnap?.fcfMarginYahoo??null,
      summaryDegraded:true,summaryTs:_rPrevSnap?.summaryTs??null,summaryTsEpoch:_rPrevSnap?.summaryTsEpoch??null,
      ts:nowPT(),tsEpoch:Date.now(),isLive:true
    };
    // Save pending earnings date + promote passed dates to confirmed
    try{
      promoteEarningsPending(t);
      const _rFutRes=_resolveUpcomingEarnings(t,earnings?.earningsCalendar);
      if(_rFutRes.date)saveEarningsPending(t,_rFutRes.date,_rFutRes.hour||null);
      // Supplement from calendar past entries -- see _supplementConfirmedEarnings
      // in helpers.js (shared with loadTicker and prefetch.js)
      _supplementConfirmedEarnings(t,earnings?.earningsCalendar);
    }catch{}
    // Step 2: Yahoo quoteSummary (beta, short interest, R40 inputs, price targets, trends)
    setP(20,'Fetching '+t+' extended data...');
      try{const qs=await _tkTimeout(fetchQuoteSummary(t),10000,'quoteSummary');if(qs){
        snap.summaryDegraded=false;snap.summaryTs=nowPT();snap.summaryTsEpoch=Date.now();
        if(qs.sector!=null)snap.sector=qs.sector;
        if(qs.industry!=null)snap.industry=qs.industry;
        if(qs.beta!=null)snap.beta=qs.beta;
        if(qs.ptMean){snap.ptMean=qs.ptMean;snap.ptHigh=qs.ptHigh||null;snap.ptLow=qs.ptLow||null;snap.ptAnalysts=qs.ptAnalysts||null;}
        if(qs.pegRatio!=null)snap.pegRatio=qs.pegRatio;
        if(qs.evToEbitda!=null)snap.evToEbitda=qs.evToEbitda;
        if(qs.shortPctFloat!=null){snap.shortPctFloat=qs.shortPctFloat;snap.shortRatioYahoo=qs.shortRatioYahoo;}
        if(qs.totalAssets!=null)snap.totalAssets=qs.totalAssets;
        if(qs.earningsTrend&&qs.earningsTrend.length)snap.earningsTrend=qs.earningsTrend;
        if(qs.recTrend&&qs.recTrend.length)snap.recTrend=qs.recTrend;
        if(qs.earningsHistoryYahoo&&qs.earningsHistoryYahoo.length){snap.earningsHistoryYahoo=qs.earningsHistoryYahoo;if(typeof _earningsTelemetryCapture==='function')_earningsTelemetryCapture(t,qs.earningsHistoryYahoo,'Yahoo quoteSummary',snap);}
        if(qs.revenueGrowthYahoo!=null)snap.revenueGrowthYahoo=qs.revenueGrowthYahoo;
        if(qs.operatingMarginsYahoo!=null)snap.operatingMarginsYahoo=qs.operatingMarginsYahoo;
        if(qs.freeCashflowYahoo!=null&&qs.totalRevenueYahoo!=null&&qs.totalRevenueYahoo!==0)
          snap.fcfMarginYahoo=qs.freeCashflowYahoo/qs.totalRevenueYahoo;
      }}catch{}
      if(priceTargetS&&priceTargetS.targetMean){snap.ptMean=priceTargetS.targetMean||null;snap.ptHigh=priceTargetS.targetHigh||null;snap.ptLow=priceTargetS.targetLow||null;}
    S.set('snap_'+t,snap);
    if(_fetchUpgrades&&upgrades!==null){
      S.set('upgrades_'+t,{data:upgrades&&upgrades.length?upgrades.slice(0,6):[],ts:nowPT(),tsEpoch:Date.now()});
    }
    // Step 3: Price history
    setP(35,'Fetching '+t+' price history...');
    // 2Y history was already fetched above (needed for the price fallback) --
    // only intraday remains to fetch here now.
    try{
      const _idRes=await _tkTimeout(yahooHistory(t,'1d','5m'),10000,'intraday').catch(e=>{console.warn('intraday failed:',t,e?.message);return null;});
      if(!_rh2)throw new Error('hist2y unavailable');
      const _rts=_rh2.timestamps.map(d=>Math.floor(d.getTime()/1000));
      const _rcl=_rh2.closes.map(v=>v!=null?Math.round(v*100)/100:null);
      const _rvl=_rh2.volumes?_rh2.volumes.map(v=>v||0):null;
      const _rac=_rh2.adjcloses?_rh2.adjcloses.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _rop=_rh2.opens?_rh2.opens.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _rhi=_rh2.highs?_rh2.highs.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _rlo=_rh2.lows?_rh2.lows.map(v=>v!=null?Math.round(v*100)/100:null):null;
      const _rn=nowPT();
      S.set('hist2y_'+t,{timestamps:_rts,closes:_rcl,volumes:_rvl,adjcloses:_rac,opens:_rop,highs:_rhi,lows:_rlo,ts:_rn,tsEpoch:Date.now()});
      _storeIntradayCache(t,_idRes);
    }catch(e){console.warn('refreshSingle hist2y failed:',t,e?.message);}
    // Historical earnings dates for the chart markers. Called directly here
    // rather than relying on the loadTicker() call at the end of this function
    // to reach it -- loadTicker() checks its own cache-freshness gate first,
    // and since the snap above was just written, it looks fresh and
    // loadTicker() takes the restore-from-cache shortcut, never reaching its
    // own copy of this logic. Calling it directly here (matching how
    // prefetch.js does it independently) guarantees it always runs on an
    // individual ticker refresh, not just during Prefetch All.
    _buildEarningsHistory(t);
    // Multiple History (TTM & forward P/E) -- same ordering requirement as
    // loadTicker: must run after both hist2y_ and earnings_hist_ are current.
    _updateMultipleHistory(t,S.get('snap_'+t),S.get('hist2y_'+t));
    _updateNextFYHistory(t,S.get('snap_'+t),S.get('hist2y_'+t));
    // Step 4: News
    setP(50,'Fetching '+t+' news...');
    try{const newsData=await _tkTimeout(fetchNews(t),10000,'news');S.set('news_'+t,{items:(newsData||[]).slice(0,10).map(n=>({headline:n.headline,summary:n.summary?n.summary.slice(0,200):null,url:n.url,source:n.source,datetime:n.datetime,sentiment:n.sentiment})),ts:nowPT(),tsEpoch:Date.now()});}catch{}
    // Step 5: Options chain top-level
    setP(65,'Fetching '+t+' options chain...');
    let optionsLoaded=false;
    // Manual refresh always fetches options -- user explicitly requested fresh data.
    // Validation still guards against writing synthetic/zeroed data over good cache.
    // Three flags, not one -- they answer different questions and the
    // fallback check below needs to tell them apart:
    // _tickerFetchFailed: did the live fetch ITSELF fail (network error,
    //   timeout)? Nothing about this run's data can be trusted at all, so
    //   falling back to "is there any usable (possibly older) cache" is the
    //   right safety net -- same as build 480's original behavior.
    // _tickerWriteFailed: did THIS RUN fail to end up with usable ticker-
    //   level metadata -- either the write itself failed (fetch succeeded,
    //   storage rejected it), or the only thing written was a synthetic
    //   placeholder (a successful write, but not usable data)? Same
    //   fallback applies either way -- nothing usable came from this run.
    // _anyExpWriteFailed: did a per-expiration write fail even though the
    //   ticker-level write succeeded? Here the fallback check would almost
    //   always find something (we just wrote it), which would silently mask
    //   exactly the failure being tracked -- so it must NOT trigger the
    //   fallback on its own.
    let _tickerFetchFailed=false,_tickerWriteFailed=false,_anyExpWriteFailed=false;
    {
      try{
        const opts=await _tkTimeout(yahooOptionsViaProxy(t),15000,'options');
        // Validate before writing -- reject synthetic/zeroed post-cutoff data
        const _rtv=_validateOptionsData(opts);
        if(_rtv.valid){
          if(!S.set('options_'+t,{data:slimOptionsData(opts),ts:nowPT(),tsEpoch:Date.now()}))_tickerWriteFailed=true;
        }else if(!S.get('options_'+t)){
          S.set('options_'+t,{data:slimOptionsData(opts),ts:nowPT(),tsEpoch:Date.now(),synthetic:true});
          // Regardless of whether that write itself succeeded, a synthetic
          // placeholder is not usable data -- four builds in a row (481, 485,
          // 488, this one) each fixed a different way a plain success/fail
          // boolean let this specific case slip through as "not a failure".
          _tickerWriteFailed=true;
        }else{
          // The implicit "preserve existing cache" case -- validation
          // failed, but something's already there, so nothing gets
          // overwritten. This never checked whether what's being preserved
          // is itself a synthetic placeholder from an earlier failed run --
          // the fifth instance of that same gap across builds 481, 485,
          // 488, and 491, all in this pair of files.
          const _ex=S.get('options_'+t);
          if(!_ex||_ex.synthetic)_tickerWriteFailed=true;
        }
        // Per-expiry chains are fetched whenever the main chain produced
        // usable options data this run (_savedOpts), regardless of window --
        // manual refresh always wants fresh data; validation below still
        // guards each expiry write individually.
        const _savedOpts=S.get('options_'+t);
        if(_savedOpts){
          _pruneExpiredOptionExpiries(t);
          const yr=opts?.optionChain?.result?.[0];
          const rawTs=yr?.expirationDates||[];
          const pairs=rawTs.map(ts=>({ts,date:new Date(ts*1000).toISOString().split('T')[0]}));
          let monthlyPairs=pairs.filter(p=>{const d=new Date(p.date+'T12:00:00Z');return(d.getUTCDay()===5||d.getUTCDay()===4)&&d.getUTCDate()>=15&&d.getUTCDate()<=21;}).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,3);
          if(monthlyPairs.length===0){const tw=Date.now()+14*86400000;monthlyPairs=pairs.filter(p=>p.ts*1000>=tw).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,3);}
          if(monthlyPairs.length===0)monthlyPairs=pairs.sort((a,b)=>a.date.localeCompare(b.date)).slice(0,3);
          // Step 6: Per-expiration chains (parallel) -- always attempt fetch,
          // validate-first logic mirrors v133 fix: write if valid regardless of window.
          const _expPairs=await Promise.all(monthlyPairs.map((pair,pi)=>{
            setP(65+pi*8,'Fetching '+t+' options exp '+(pi+1)+'/'+monthlyPairs.length+'...');
            return _tkTimeout(yahooOptionsViaProxy(t,String(pair.ts)),12000,'exp '+pair.date)
              .then(d=>({pair,data:d})).catch(()=>({pair,data:null}));
          }));
          _expPairs.forEach(({pair,data})=>{
            const _expKey='options_exp_'+t+'_'+pair.date;
            if(!data){
              // A fetch failure only counts as a real problem if there's no
              // genuinely good (non-synthetic) prior cache to fall back on --
              // previously this returned early without ever setting
              // _anyExpWriteFailed, so a wholly-failed fetch could still show
              // as "including options".
              const _ex=S.get(_expKey);
              if(!_ex||_ex.synthetic)_anyExpWriteFailed=true;
              return;
            }
            const _expv=_validateOptionsData(data);
            if(_expv.valid){
              {const _s=slimExpData(data);if(_s){if(!S.set(_expKey,{..._s,ts:nowPT(),tsEpoch:Date.now()}))_anyExpWriteFailed=true;}}
            }else if(!S.get(_expKey)){
              {const _s=slimExpData(data);if(_s)S.set(_expKey,{..._s,ts:nowPT(),tsEpoch:Date.now(),synthetic:true});}
              // Same reasoning as the ticker-level branch above -- writing a
              // synthetic placeholder isn't usable data even when the write
              // itself succeeds.
              _anyExpWriteFailed=true;
            }else{
              // Same "is what's being preserved actually real" check as the
              // fetch-failure branch above -- this used to preserve silently
              // regardless of whether the existing entry was synthetic.
              const _ex=S.get(_expKey);
              if(_ex&&!_ex.synthetic)console.warn(t+' '+pair.date+': exp rejected ('+_expv.reason+'), preserving cache');
              else{console.warn(t+' '+pair.date+': exp rejected ('+_expv.reason+'), no good prior cache to fall back on');_anyExpWriteFailed=true;}
            }
          });
          // A run with no failed writes counts as loaded even with zero
          // attempted writes (e.g. every expiration preserved existing good
          // cache).
          optionsLoaded=!_tickerWriteFailed&&!_anyExpWriteFailed;
        }
      }catch{_tickerFetchFailed=true;}
      // Fallback safety net -- runs for either a total fetch failure or a
      // ticker-level write failure (nothing fresh was persisted in either
      // case, so falling back to "is there ANY usable, possibly-older
      // cache" is the right question). Does NOT run when it was specifically
      // a per-expiration write that failed while the ticker-level write
      // succeeded: that case would almost always find the metadata we just
      // wrote and silently flip optionsLoaded back to true, masking exactly
      // the failure being tracked.
      if(!optionsLoaded&&(_tickerFetchFailed||_tickerWriteFailed)){
        const _fallback=S.get('options_'+t);
        if(_fallback&&!_fallback.synthetic)optionsLoaded=true;
      }
    }
    setP(100,'Done!');
    // Re-render ticker tab with fresh data
    currentTicker=t;
    await loadTicker();
    // A manual refresh may update option caches while the Options tab remains mounted.
    if(document.getElementById('options-ticker-select')?.value===t)_syncOptionsFreshness();
    toast(t+' refreshed'+(optionsLoaded?' including options':''),3000);
    // Update health record for this ticker
    try{
      const _h=S.get('last_refresh_health');
      if(_h?.tickers){
        // Preserve 'skipped' status if options were not explicitly fetched this run
        const _prevOpts=_h.tickers[t]?.options;
        const _newOpts=optionsLoaded?true:(_prevOpts==='skipped'?'skipped':false);
        const _finalSnap=S.get('snap_'+t);
        _h.tickers[t]={snap:true,hist:true,options:_newOpts,finnhub:!_rUpgradesErr,
          summaryDegraded:_finalSnap?.summaryDegraded||false,
          ...(_rUpgradesErr?{finnhubDetail:'upgrades: '+_rUpgradesErr.slice(0,90)}:{})};
        // Recompute summary -- uses the in-memory `watchlist` global, not
        // S.get('watchlist') directly: on a device that's never explicitly
        // added/removed a ticker yet, storage may have no 'watchlist' key
        // at all even though the in-memory global is correctly populated
        // (from defaults) and the app is otherwise working normally --
        // reading storage directly here would silently report 0 total.
        const _ok=watchlist.filter(tk=>_h.tickers[tk]?.snap&&_h.tickers[tk]?.hist&&_h.tickers[tk]?.finnhub).length;
        _h.summary={total:watchlist.length,ok:_ok,
          failed:watchlist.filter(tk=>!(_h.tickers[tk]?.snap&&_h.tickers[tk]?.hist&&_h.tickers[tk]?.finnhub)),
          degraded:watchlist.filter(tk=>_h.tickers[tk]?.snap&&_h.tickers[tk]?.hist&&_h.tickers[tk]?.finnhub&&_h.tickers[tk]?.summaryDegraded)};
        _h.completedTs=nowPT();
        S.set('last_refresh_health',_h);
        if(typeof _updateRefreshHealthBadge==='function')_updateRefreshHealthBadge();
      }
    }catch{}
  }catch(e){
    toast('Refresh failed: '+e.message,3000);
  }finally{
    btn.disabled=false;
    setTimeout(()=>{prog.style.display='none';bar.style.width='0%';},2000);
  }
}
