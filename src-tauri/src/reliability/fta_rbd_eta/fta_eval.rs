//! Fault-tree evaluation through minimal cut sets (MOCUS-style expansion).
//!
//! The top event is expanded into cut sets bottom-up (`OR` = union of the children's cut sets,
//! `AND` = cross product, `VOTE` k-out-of-n = union of the cross products of every k inputs,
//! `INHIBIT` = input AND condition), keeping only minimal sets (absorption) at every gate.
//!
//! Common-cause failure (CCF) groups put basic events of identical components under one CCF model
//! (NUREG/CR-5485, IEC 61508-6 Annex D). Each member is then failed by its independent part or by
//! any CCF event of a member subset that contains it, all these events being independent:
//!
//! - multiple Greek letter (MGL), up to 4 members, ρ₁ = 1, ρ₂ = β, ρ₃ = γ, ρ₄ = δ, ρₘ₊₁ = 0:
//!   `Q_k = Π_{i≤k} ρᵢ · (1 − ρ_{k+1}) · Qt / C(m−1, k−1)` for each subset of `k` members;
//! - β-factor: the MGL model with ρ = 1 above β, so `Q₁ = (1 − β)·Qt` and one event of all `m`
//!   members `Qₘ = β·Qt`.
//!
//! The top-event probability is then computed from the minimal cut sets, assuming independent
//! events:
//!
//! - up to [`EXACT_MCS_LIMIT`] minimal cut sets: exact, by inclusion–exclusion over the cut sets
//!   (a basic event shared by several branches is counted once, unlike gate-by-gate evaluation);
//! - above that: the min-cut upper bound `1 − Π(1 − P(Cᵢ))`, which is conservative and reported
//!   as such in `probability_method`.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};

/// Persisted with each evaluation so stored results can be traced to the method that produced them.
pub const FTA_ALGORITHM_VERSION: &str = "fta_mcs_v3";
/// Number of minimal cut sets up to which the top probability is exact (2^n inclusion–exclusion terms).
pub const EXACT_MCS_LIMIT: usize = 16;
/// Guard against combinatorial explosion of intermediate cut sets.
pub const MAX_CUT_SETS: usize = 50_000;
/// The MGL model is given by β, γ and δ: groups of at most 4 members.
pub const MGL_MAX_MEMBERS: usize = 4;
/// Largest common-cause group (β-factor); member subsets are enumerated on a bit mask.
pub const CCF_MAX_MEMBERS: usize = 16;
/// Relative tolerance on equal member probabilities inside a CCF group.
const CCF_EQUAL_TOLERANCE: f64 = 1e-9;

pub const METHOD_EXACT: &str = "exact_inclusion_exclusion";
pub const METHOD_MCUB: &str = "min_cut_upper_bound";

#[derive(Debug, Deserialize)]
pub struct FtaGraph {
    pub spec_version: u32,
    pub top_id: String,
    pub nodes: HashMap<String, FtaNodeKind>,
    /// Common-cause failure groups over basic events (absent in graphs saved before CCF support).
    #[serde(default)]
    pub ccf_groups: Vec<CcfGroup>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum FtaNodeKind {
    Basic {
        p: f64,
    },
    And {
        inputs: Vec<String>,
    },
    Or {
        inputs: Vec<String>,
    },
    /// K-out-of-N gate: fails when at least `k` of its `inputs` fail.
    Vote {
        k: usize,
        inputs: Vec<String>,
    },
    /// Inhibit gate: `input` propagates only while `condition` holds (an AND of the two).
    Inhibit {
        input: String,
        condition: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CcfModel {
    BetaFactor,
    Mgl,
}

#[derive(Debug, Deserialize)]
pub struct CcfGroup {
    pub id: String,
    pub model: CcfModel,
    /// Basic events of identical components (same total probability).
    pub members: Vec<String>,
    pub beta: f64,
    /// MGL, groups of 3 or 4 members.
    #[serde(default)]
    pub gamma: Option<f64>,
    /// MGL, groups of 4 members.
    #[serde(default)]
    pub delta: Option<f64>,
}

/// One common-cause event of a CCF group, as it appears in the cut sets.
#[derive(Debug, Serialize)]
pub struct CcfEventResult {
    pub id: String,
    pub group_id: String,
    pub model: CcfModel,
    /// Members failed together by this event.
    pub members: Vec<String>,
    pub probability: f64,
}

#[derive(Debug, Serialize)]
pub struct FtaEvalResult {
    pub top_probability: f64,
    pub minimal_cut_sets: Vec<Vec<String>>,
    /// Probability of each minimal cut set (same order as `minimal_cut_sets`).
    pub cut_set_probabilities: Vec<f64>,
    /// Basic events and CCF events. A CCF member's id stands for its independent failure.
    pub basic_event_ids: Vec<String>,
    /// Probability used for every id of `basic_event_ids` (a CCF member: its independent part).
    pub event_probabilities: HashMap<String, f64>,
    pub ccf_events: Vec<CcfEventResult>,
    /// `exact_inclusion_exclusion` or `min_cut_upper_bound`.
    pub probability_method: String,
    pub algorithm_version: String,
    pub message: String,
}

type CutSet = BTreeSet<String>;

/// Graph plus the events every basic event expands to (itself, or its CCF events).
struct Ctx<'a> {
    graph: &'a FtaGraph,
    /// CCF member → the CCF event ids that fail it (its independent part is the member id itself).
    member_ccf: HashMap<&'a str, Vec<String>>,
}

/// Keeps only minimal sets: drops duplicates and every set that contains another one.
fn minimize(mut sets: Vec<CutSet>) -> Vec<CutSet> {
    sets.sort_by(|a, b| a.len().cmp(&b.len()).then_with(|| a.cmp(b)));
    sets.dedup();
    let mut minimal: Vec<CutSet> = Vec::with_capacity(sets.len());
    for s in sets {
        if !minimal.iter().any(|m| m.is_subset(&s)) {
            minimal.push(s);
        }
    }
    minimal
}

fn cross(acc: &[CutSet], child: &[CutSet], id: &str) -> Result<Vec<CutSet>, String> {
    if acc.len().saturating_mul(child.len()) > MAX_CUT_SETS {
        return Err(too_many(id));
    }
    let mut next = Vec::with_capacity(acc.len() * child.len());
    for a in acc {
        for b in child {
            next.push(a.union(b).cloned().collect::<CutSet>());
        }
    }
    Ok(next)
}

fn too_many(id: &str) -> String {
    format!("GATE_REL_FTA_TOO_MANY_CUT_SETS: more than {MAX_CUT_SETS} cut sets under '{id}'")
}

fn cut_sets(ctx: &Ctx, id: &str, visiting: &mut HashSet<String>) -> Result<Vec<CutSet>, String> {
    if !visiting.insert(id.to_string()) {
        return Err(format!("FTA cycle at '{id}'"));
    }
    let node = ctx
        .graph
        .nodes
        .get(id)
        .ok_or_else(|| format!("FTA missing node '{id}'"))?;
    let out = match node {
        FtaNodeKind::Basic { .. } => {
            let mut sets = vec![CutSet::from([id.to_string()])];
            if let Some(events) = ctx.member_ccf.get(id) {
                sets.extend(events.iter().map(|e| CutSet::from([e.clone()])));
            }
            sets
        }
        // An OR gate without inputs never fails: no cut set.
        FtaNodeKind::Or { inputs } => {
            let mut all = Vec::new();
            for c in inputs {
                all.extend(cut_sets(ctx, c, visiting)?);
                if all.len() > MAX_CUT_SETS {
                    return Err(too_many(id));
                }
            }
            minimize(all)
        }
        // An AND gate without inputs is always failed: the empty cut set.
        FtaNodeKind::And { inputs } => and_of(ctx, id, inputs.iter().map(String::as_str), visiting)?,
        FtaNodeKind::Inhibit { input, condition } => {
            and_of(ctx, id, [input.as_str(), condition.as_str()].into_iter(), visiting)?
        }
        FtaNodeKind::Vote { k, inputs } => {
            let k = *k;
            // dp[j]: minimal cut sets that fail j of the inputs seen so far.
            let mut dp: Vec<Vec<CutSet>> = vec![Vec::new(); k + 1];
            dp[0] = vec![CutSet::new()];
            for (i, c) in inputs.iter().enumerate() {
                let child = cut_sets(ctx, c, visiting)?;
                for j in (1..=k.min(i + 1)).rev() {
                    if dp[j - 1].is_empty() {
                        continue;
                    }
                    let mut merged = cross(&dp[j - 1], &child, id)?;
                    merged.append(&mut dp[j]);
                    if merged.len() > MAX_CUT_SETS {
                        return Err(too_many(id));
                    }
                    dp[j] = minimize(merged);
                }
            }
            std::mem::take(&mut dp[k])
        }
    };
    visiting.remove(id);
    Ok(out)
}

fn and_of<'s>(
    ctx: &Ctx,
    id: &str,
    inputs: impl Iterator<Item = &'s str>,
    visiting: &mut HashSet<String>,
) -> Result<Vec<CutSet>, String> {
    let mut acc: Vec<CutSet> = vec![CutSet::new()];
    for c in inputs {
        let child = cut_sets(ctx, c, visiting)?;
        acc = minimize(cross(&acc, &child, id)?);
    }
    Ok(acc)
}

fn check_gates(graph: &FtaGraph) -> Result<(), String> {
    for (id, node) in &graph.nodes {
        match node {
            FtaNodeKind::Basic { p } => {
                if !p.is_finite() || !(0.0..=1.0).contains(p) {
                    return Err(format!("FTA basic event '{id}' has probability {p} outside [0, 1]"));
                }
            }
            FtaNodeKind::Vote { k, inputs } => {
                let distinct: HashSet<&String> = inputs.iter().collect();
                if distinct.len() != inputs.len() {
                    return Err(format!("GATE_REL_FTA_VOTE: gate '{id}' lists the same input twice"));
                }
                if *k == 0 || *k > inputs.len() {
                    return Err(format!(
                        "GATE_REL_FTA_VOTE: gate '{id}' needs k between 1 and its {} inputs (k = {k})",
                        inputs.len()
                    ));
                }
            }
            FtaNodeKind::Inhibit { input, condition } => {
                if input == condition {
                    return Err(format!(
                        "GATE_REL_FTA_INHIBIT: gate '{id}' uses the same event as input and condition"
                    ));
                }
            }
            FtaNodeKind::And { .. } | FtaNodeKind::Or { .. } => {}
        }
    }
    Ok(())
}

fn fraction(name: &str, group: &str, v: Option<f64>) -> Result<f64, String> {
    match v {
        Some(x) if x.is_finite() && (0.0..=1.0).contains(&x) => Ok(x),
        Some(x) => Err(format!(
            "GATE_REL_FTA_CCF_FACTOR: group '{group}': {name} = {x} is outside [0, 1]"
        )),
        None => Err(format!("GATE_REL_FTA_CCF_FACTOR: group '{group}' needs {name}")),
    }
}

fn binomial(n: usize, k: usize) -> f64 {
    (0..k).fold(1.0, |acc, i| acc * (n - i) as f64 / (i + 1) as f64)
}

/// All subsets of `members` with exactly `k` elements, in lexicographic order of positions.
fn subsets(members: &[String], k: usize) -> Vec<Vec<String>> {
    let m = members.len();
    let mut out = Vec::new();
    for mask in 0usize..(1usize << m) {
        if mask.count_ones() as usize == k {
            out.push(
                (0..m)
                    .filter(|i| mask & (1 << i) != 0)
                    .map(|i| members[i].clone())
                    .collect(),
            );
        }
    }
    out
}

/// Validates the CCF groups and returns the probability of every event (basic events, with CCF
/// members reduced to their independent part, and CCF events) plus the CCF events themselves.
fn expand_ccf(graph: &FtaGraph) -> Result<(HashMap<String, f64>, Vec<CcfEventResult>), String> {
    let mut probs: HashMap<String, f64> = graph
        .nodes
        .iter()
        .filter_map(|(id, n)| match n {
            FtaNodeKind::Basic { p } => Some((id.clone(), *p)),
            _ => None,
        })
        .collect();
    let mut events = Vec::new();
    let mut seen_groups: HashSet<&str> = HashSet::new();
    let mut grouped: HashSet<&str> = HashSet::new();
    for g in &graph.ccf_groups {
        let gid = g.id.trim();
        if gid.is_empty() || !seen_groups.insert(gid) {
            return Err(format!(
                "GATE_REL_FTA_CCF_GROUP: CCF group id '{}' is empty or used twice",
                g.id
            ));
        }
        if g.members.len() < 2 {
            return Err(format!(
                "GATE_REL_FTA_CCF_GROUP: group '{gid}' needs at least 2 members"
            ));
        }
        let m = g.members.len();
        if m > CCF_MAX_MEMBERS {
            return Err(format!(
                "GATE_REL_FTA_CCF_GROUP: group '{gid}': at most {CCF_MAX_MEMBERS} members ({m} given)"
            ));
        }
        if g.model == CcfModel::Mgl && m > MGL_MAX_MEMBERS {
            return Err(format!(
                "GATE_REL_FTA_CCF_GROUP: group '{gid}': the MGL model takes at most {MGL_MAX_MEMBERS} members ({m} given)"
            ));
        }
        let mut qt: Option<f64> = None;
        for mem in &g.members {
            let Some(FtaNodeKind::Basic { p }) = graph.nodes.get(mem) else {
                return Err(format!(
                    "GATE_REL_FTA_CCF_GROUP: group '{gid}': member '{mem}' is not a basic event"
                ));
            };
            if !grouped.insert(mem.as_str()) {
                return Err(format!(
                    "GATE_REL_FTA_CCF_GROUP: basic event '{mem}' is in two CCF groups or twice in one"
                ));
            }
            match qt {
                None => qt = Some(*p),
                Some(q) if (q - p).abs() <= CCF_EQUAL_TOLERANCE * q.abs().max(p.abs()) => {}
                Some(q) => {
                    return Err(format!(
                        "GATE_REL_FTA_CCF_UNEQUAL: group '{gid}': members must have the same probability ({q} and {p})"
                    ))
                }
            }
        }
        let qt = qt.unwrap_or(0.0);
        // ρ₁ … ρₘ, then ρₘ₊₁ = 0.
        let mut rho = vec![1.0, fraction("beta", gid, Some(g.beta))?];
        for (name, v) in [("gamma", g.gamma), ("delta", g.delta)].into_iter().take(m - 2) {
            rho.push(match g.model {
                CcfModel::BetaFactor => 1.0,
                CcfModel::Mgl => fraction(name, gid, v)?,
            });
        }
        while rho.len() < m {
            rho.push(1.0); // β-factor only: every common failure takes all members.
        }
        rho.push(0.0);
        let q = |k: usize| rho[..k].iter().product::<f64>() * (1.0 - rho[k]) * qt / binomial(m - 1, k - 1);
        for mem in &g.members {
            probs.insert(mem.clone(), q(1));
        }
        for k in 2..=m {
            let qk = q(k);
            if qk <= 0.0 {
                continue;
            }
            for set in subsets(&g.members, k) {
                let eid = format!("ccf:{gid}:{}", set.join("+"));
                if graph.nodes.contains_key(&eid) || probs.contains_key(&eid) {
                    return Err(format!("GATE_REL_FTA_CCF_GROUP: event id '{eid}' is already used"));
                }
                probs.insert(eid.clone(), qk);
                events.push(CcfEventResult {
                    id: eid,
                    group_id: gid.to_string(),
                    model: g.model,
                    members: set,
                    probability: qk,
                });
            }
        }
    }
    Ok((probs, events))
}

fn set_probability(probs: &HashMap<String, f64>, set: &CutSet) -> f64 {
    set.iter().map(|b| probs.get(b).copied().unwrap_or(0.0)).product()
}

/// Exact P(∪ Cᵢ) by inclusion–exclusion; the probability of an intersection of cut sets is the
/// product over the union of their events (independent events).
fn inclusion_exclusion(probs: &HashMap<String, f64>, sets: &[CutSet]) -> f64 {
    let n = sets.len();
    let mut total = 0.0_f64;
    for mask in 1usize..(1usize << n) {
        let mut union = CutSet::new();
        for (i, s) in sets.iter().enumerate() {
            if mask & (1 << i) != 0 {
                union.extend(s.iter().cloned());
            }
        }
        let term = set_probability(probs, &union);
        if mask.count_ones() % 2 == 1 {
            total += term;
        } else {
            total -= term;
        }
    }
    total.clamp(0.0, 1.0)
}

/// Top-event probability of the minimal cut sets and the method used: exact inclusion–exclusion
/// up to [`EXACT_MCS_LIMIT`] sets, the min-cut upper bound above.
fn top_from_sets(probs: &HashMap<String, f64>, minimal: &[CutSet]) -> (f64, &'static str) {
    if minimal.is_empty() {
        (0.0, METHOD_EXACT)
    } else if minimal.len() <= EXACT_MCS_LIMIT {
        (inclusion_exclusion(probs, minimal), METHOD_EXACT)
    } else {
        let survive: f64 = minimal.iter().map(|s| 1.0 - set_probability(probs, s)).product();
        ((1.0 - survive).clamp(0.0, 1.0), METHOD_MCUB)
    }
}

/// Top-event probability of minimal cut sets already found (as [`evaluate_fta`] returns them)
/// under other event probabilities, by the same method: the cut sets depend on the gates only, so
/// importance measures change one event's probability without expanding the tree again.
#[must_use]
pub fn top_probability_of(probs: &HashMap<String, f64>, minimal_cut_sets: &[Vec<String>]) -> f64 {
    let sets: Vec<CutSet> = minimal_cut_sets.iter().map(|s| s.iter().cloned().collect()).collect();
    top_from_sets(probs, &sets).0
}

pub fn evaluate_fta(graph: &FtaGraph) -> Result<FtaEvalResult, String> {
    check_gates(graph)?;
    let (probs, ccf_events) = expand_ccf(graph)?;
    let mut member_ccf: HashMap<&str, Vec<String>> = HashMap::new();
    for e in &ccf_events {
        for mem in &e.members {
            if let Some((key, _)) = graph.nodes.get_key_value(mem) {
                member_ccf.entry(key.as_str()).or_default().push(e.id.clone());
            }
        }
    }
    let ctx = Ctx { graph, member_ccf };

    let mut basics: Vec<String> = probs.keys().cloned().collect();
    basics.sort();

    let mut visiting = HashSet::new();
    let minimal = cut_sets(&ctx, &graph.top_id, &mut visiting)?;
    let cut_probs: Vec<f64> = minimal.iter().map(|s| set_probability(&probs, s)).collect();

    let (top, method) = top_from_sets(&probs, &minimal);
    let message = if minimal.is_empty() {
        "The top event cannot occur (no cut set).".to_string()
    } else if method == METHOD_MCUB {
        format!(
            "{} minimal cut sets: top probability is the min-cut upper bound (conservative).",
            minimal.len()
        )
    } else {
        String::new()
    };

    Ok(FtaEvalResult {
        top_probability: top,
        minimal_cut_sets: minimal.into_iter().map(|s| s.into_iter().collect()).collect(),
        cut_set_probabilities: cut_probs,
        basic_event_ids: basics,
        event_probabilities: probs,
        ccf_events,
        probability_method: method.to_string(),
        algorithm_version: FTA_ALGORITHM_VERSION.to_string(),
        message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basic(p: f64) -> FtaNodeKind {
        FtaNodeKind::Basic { p }
    }
    fn or(inputs: &[&str]) -> FtaNodeKind {
        FtaNodeKind::Or {
            inputs: inputs.iter().map(|s| (*s).to_string()).collect(),
        }
    }
    fn and(inputs: &[&str]) -> FtaNodeKind {
        FtaNodeKind::And {
            inputs: inputs.iter().map(|s| (*s).to_string()).collect(),
        }
    }
    fn graph(nodes: Vec<(&str, FtaNodeKind)>) -> FtaGraph {
        FtaGraph {
            spec_version: 1,
            top_id: "top".into(),
            nodes: nodes.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
            ccf_groups: Vec::new(),
        }
    }

    #[test]
    fn or_of_two_basics() {
        let g = graph(vec![("top", or(&["a", "b"])), ("a", basic(0.1)), ("b", basic(0.2))]);
        let r = evaluate_fta(&g).unwrap();
        assert!((r.top_probability - (1.0 - 0.9 * 0.8)).abs() < 1e-12);
        assert_eq!(r.minimal_cut_sets, vec![vec!["a".to_string()], vec!["b".to_string()]]);
        assert_eq!(r.probability_method, METHOD_EXACT);
    }

    /// A basic event shared by two branches: gate-by-gate evaluation double-counts it.
    /// top = AND(OR(a, b), OR(a, c)) ⇒ MCS {a}, {b, c}; P = pa + pb·pc − pa·pb·pc.
    #[test]
    fn shared_event_is_counted_once() {
        let (pa, pb, pc) = (0.1, 0.2, 0.3);
        let g = graph(vec![
            ("top", and(&["g1", "g2"])),
            ("g1", or(&["a", "b"])),
            ("g2", or(&["a", "c"])),
            ("a", basic(pa)),
            ("b", basic(pb)),
            ("c", basic(pc)),
        ]);
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(
            r.minimal_cut_sets,
            vec![vec!["a".to_string()], vec!["b".to_string(), "c".to_string()]]
        );
        let exact = pa + pb * pc - pa * pb * pc;
        assert!((r.top_probability - exact).abs() < 1e-12, "{}", r.top_probability);
        let gate_by_gate = (1.0 - (1.0 - pa) * (1.0 - pb)) * (1.0 - (1.0 - pa) * (1.0 - pc));
        assert!((r.top_probability - gate_by_gate).abs() > 1e-3);
        assert_eq!(r.cut_set_probabilities.len(), 2);
    }

    #[test]
    fn absorption_removes_non_minimal_sets() {
        // top = OR(a, AND(a, b)) ⇒ {a} only.
        let g = graph(vec![
            ("top", or(&["a", "g"])),
            ("g", and(&["a", "b"])),
            ("a", basic(0.5)),
            ("b", basic(0.5)),
        ]);
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(r.minimal_cut_sets, vec![vec!["a".to_string()]]);
        assert!((r.top_probability - 0.5).abs() < 1e-12);
    }

    #[test]
    fn many_cut_sets_use_the_upper_bound() {
        let names: Vec<String> = (0..20).map(|i| format!("e{i:02}")).collect();
        let refs: Vec<&str> = names.iter().map(String::as_str).collect();
        let mut nodes = vec![("top", or(&refs))];
        for n in &refs {
            nodes.push((*n, basic(0.01)));
        }
        let r = evaluate_fta(&graph(nodes)).unwrap();
        assert_eq!(r.probability_method, METHOD_MCUB);
        // Disjoint single-event cut sets: the bound is exact here.
        assert!((r.top_probability - (1.0 - 0.99_f64.powi(20))).abs() < 1e-12);
    }

    #[test]
    fn empty_or_never_fails_and_empty_and_always_fails() {
        let r = evaluate_fta(&graph(vec![("top", or(&[]))])).unwrap();
        assert!(r.top_probability.abs() < 1e-12);
        assert!(r.minimal_cut_sets.is_empty());
        let r = evaluate_fta(&graph(vec![("top", and(&[]))])).unwrap();
        assert!((r.top_probability - 1.0).abs() < 1e-12);
    }

    #[test]
    fn invalid_probability_and_cycles_are_rejected() {
        assert!(evaluate_fta(&graph(vec![("top", basic(2.0))])).is_err());
        let g = graph(vec![("top", or(&["g"])), ("g", and(&["top"]))]);
        assert!(evaluate_fta(&g).unwrap_err().contains("cycle"));
        assert!(evaluate_fta(&graph(vec![("top", or(&["missing"]))])).is_err());
    }

    fn vote(k: usize, inputs: &[&str]) -> FtaNodeKind {
        FtaNodeKind::Vote {
            k,
            inputs: inputs.iter().map(|s| (*s).to_string()).collect(),
        }
    }
    fn group(
        id: &str,
        model: CcfModel,
        members: &[&str],
        beta: f64,
        gamma: Option<f64>,
        delta: Option<f64>,
    ) -> CcfGroup {
        CcfGroup {
            id: id.into(),
            model,
            members: members.iter().map(|s| (*s).to_string()).collect(),
            beta,
            gamma,
            delta,
        }
    }
    fn close(a: f64, b: f64, tol: f64) -> bool {
        (a - b).abs() <= tol * b.abs().max(1e-300)
    }

    #[test]
    fn two_out_of_three_vote() {
        let p: f64 = 0.1;
        let g = graph(vec![
            ("top", vote(2, &["a", "b", "c"])),
            ("a", basic(p)),
            ("b", basic(p)),
            ("c", basic(p)),
        ]);
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(r.minimal_cut_sets.len(), 3);
        let exact = 3.0 * p * p * (1.0 - p) + p.powi(3);
        assert!(close(r.top_probability, exact, 1e-12), "{}", r.top_probability);
    }

    #[test]
    fn vote_one_is_or_and_vote_n_is_and() {
        let leaves = || vec![("a", basic(0.2)), ("b", basic(0.3)), ("c", basic(0.4))];
        let run = |top: FtaNodeKind| {
            let mut n = leaves();
            n.push(("top", top));
            evaluate_fta(&graph(n)).unwrap()
        };
        let v1 = run(vote(1, &["a", "b", "c"]));
        let or3 = run(or(&["a", "b", "c"]));
        assert_eq!(v1.minimal_cut_sets, or3.minimal_cut_sets);
        assert!(close(v1.top_probability, or3.top_probability, 1e-12));
        let v3 = run(vote(3, &["a", "b", "c"]));
        assert_eq!(v3.minimal_cut_sets, vec![vec!["a".to_string(), "b".into(), "c".into()]]);
        assert!(close(v3.top_probability, 0.2 * 0.3 * 0.4, 1e-12));
    }

    #[test]
    fn vote_counts_a_shared_event_once() {
        // 2oo3 of (A, B, A or C): minimal cut sets {A} and {B, C}.
        let g = graph(vec![
            ("top", vote(2, &["a", "b", "x"])),
            ("x", or(&["a", "c"])),
            ("a", basic(0.1)),
            ("b", basic(0.1)),
            ("c", basic(0.1)),
        ]);
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(
            r.minimal_cut_sets,
            vec![vec!["a".to_string()], vec!["b".to_string(), "c".to_string()]]
        );
        assert!(close(r.top_probability, 0.1 + 0.01 - 0.001, 1e-12));
    }

    #[test]
    fn inhibit_is_input_and_condition() {
        let g = graph(vec![
            (
                "top",
                FtaNodeKind::Inhibit {
                    input: "leak".into(),
                    condition: "ignition".into(),
                },
            ),
            ("leak", basic(0.2)),
            ("ignition", basic(0.5)),
        ]);
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(r.minimal_cut_sets.len(), 1);
        assert!(close(r.top_probability, 0.1, 1e-12));
    }

    #[test]
    fn beta_factor_on_a_redundant_pair() {
        let (qt, beta) = (0.01, 0.1);
        let mut g = graph(vec![("top", and(&["a", "b"])), ("a", basic(qt)), ("b", basic(qt))]);
        g.ccf_groups = vec![group("pumps", CcfModel::BetaFactor, &["a", "b"], beta, None, None)];
        let r = evaluate_fta(&g).unwrap();
        let q1 = (1.0 - beta) * qt;
        let qc = beta * qt;
        assert_eq!(r.ccf_events.len(), 1);
        assert_eq!(r.ccf_events[0].id, "ccf:pumps:a+b");
        assert!(close(r.ccf_events[0].probability, qc, 1e-12));
        assert!(close(r.event_probabilities["a"], q1, 1e-12));
        assert_eq!(r.minimal_cut_sets.len(), 2);
        assert!(close(r.top_probability, q1 * q1 + qc - q1 * q1 * qc, 1e-12));
    }

    #[test]
    fn beta_factor_on_three_members_has_one_common_event() {
        let mut g = graph(vec![
            ("top", vote(2, &["a", "b", "c"])),
            ("a", basic(0.01)),
            ("b", basic(0.01)),
            ("c", basic(0.01)),
        ]);
        g.ccf_groups = vec![group("g", CcfModel::BetaFactor, &["a", "b", "c"], 0.05, None, None)];
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(r.ccf_events.len(), 1);
        assert_eq!(r.ccf_events[0].members.len(), 3);
        assert_eq!(r.minimal_cut_sets.len(), 4);
    }

    /// MGL on 2oo3 against brute-force enumeration of the 7 independent events.
    #[test]
    fn mgl_two_out_of_three_matches_enumeration() {
        let (qt, beta, gamma) = (0.01, 0.1, 0.2);
        let mut g = graph(vec![
            ("top", vote(2, &["a", "b", "c"])),
            ("a", basic(qt)),
            ("b", basic(qt)),
            ("c", basic(qt)),
        ]);
        g.ccf_groups = vec![group("g", CcfModel::Mgl, &["a", "b", "c"], beta, Some(gamma), None)];
        let r = evaluate_fta(&g).unwrap();
        let q1 = (1.0 - beta) * qt;
        let q2 = beta * (1.0 - gamma) * qt / 2.0;
        let q3 = beta * gamma * qt;
        assert_eq!(r.ccf_events.len(), 4);
        assert!(close(r.event_probabilities["ccf:g:a+b"], q2, 1e-12));
        assert!(close(r.event_probabilities["ccf:g:a+b+c"], q3, 1e-12));
        assert_eq!(r.minimal_cut_sets.len(), 7);
        // Events: a, b, c, ab, ac, bc, abc.
        let probs = [q1, q1, q1, q2, q2, q2, q3];
        let hits: [[bool; 3]; 7] = [
            [true, false, false],
            [false, true, false],
            [false, false, true],
            [true, true, false],
            [true, false, true],
            [false, true, true],
            [true, true, true],
        ];
        let mut exact = 0.0;
        for state in 0u32..(1 << 7) {
            let mut failed = [false; 3];
            let mut pr = 1.0;
            for e in 0..7 {
                if state & (1 << e) != 0 {
                    pr *= probs[e];
                    for m in 0..3 {
                        failed[m] |= hits[e][m];
                    }
                } else {
                    pr *= 1.0 - probs[e];
                }
            }
            if failed.iter().filter(|f| **f).count() >= 2 {
                exact += pr;
            }
        }
        assert!(
            close(r.top_probability, exact, 1e-10),
            "{} vs {exact}",
            r.top_probability
        );
        // Rare-event value of NUREG/CR-5485: 3·Q1² + 3·Q2 + Q3.
        assert!(close(r.top_probability, 3.0 * q1 * q1 + 3.0 * q2 + q3, 0.01));
    }

    #[test]
    fn mgl_four_members_uses_delta() {
        let (qt, b, c, d) = (0.02, 0.1, 0.3, 0.5);
        let mut g = graph(vec![
            ("top", and(&["a", "b", "c", "d"])),
            ("a", basic(qt)),
            ("b", basic(qt)),
            ("c", basic(qt)),
            ("d", basic(qt)),
        ]);
        g.ccf_groups = vec![group("g", CcfModel::Mgl, &["a", "b", "c", "d"], b, Some(c), Some(d))];
        let r = evaluate_fta(&g).unwrap();
        assert_eq!(r.ccf_events.len(), 6 + 4 + 1);
        assert!(close(
            r.event_probabilities["ccf:g:a+b"],
            b * (1.0 - c) * qt / 3.0,
            1e-12
        ));
        assert!(close(
            r.event_probabilities["ccf:g:a+b+c"],
            b * c * (1.0 - d) * qt / 3.0,
            1e-12
        ));
        assert!(close(r.event_probabilities["ccf:g:a+b+c+d"], b * c * d * qt, 1e-12));
        // Sum over the subsets containing one member gives back Qt (MGL normalisation).
        let total = r.event_probabilities["a"]
            + 3.0 * b * (1.0 - c) * qt / 3.0
            + 3.0 * b * c * (1.0 - d) * qt / 3.0
            + b * c * d * qt;
        assert!(close(total, qt, 1e-12));
    }

    #[test]
    fn top_probability_of_matches_a_new_evaluation() {
        let mut g = graph(vec![
            ("top", vote(2, &["a", "b", "c"])),
            ("a", basic(0.1)),
            ("b", basic(0.1)),
            ("c", basic(0.2)),
        ]);
        g.ccf_groups = vec![group("g", CcfModel::BetaFactor, &["a", "b"], 0.1, None, None)];
        let base = evaluate_fta(&g).unwrap();
        assert!(close(
            top_probability_of(&base.event_probabilities, &base.minimal_cut_sets),
            base.top_probability,
            1e-15
        ));
        // Event c failed for sure: same as evaluating the tree again with p(c) = 1.
        let mut probs = base.event_probabilities.clone();
        probs.insert("c".into(), 1.0);
        g.nodes.insert("c".into(), basic(1.0));
        let again = evaluate_fta(&g).unwrap();
        assert!(close(
            top_probability_of(&probs, &base.minimal_cut_sets),
            again.top_probability,
            1e-12
        ));
    }

    #[test]
    fn graphs_without_ccf_groups_still_load() {
        let json = r#"{"spec_version":1,"top_id":"top","nodes":{"top":{"kind":"or","inputs":["a"]},"a":{"kind":"basic","p":0.1}}}"#;
        let g: FtaGraph = serde_json::from_str(json).unwrap();
        assert!(g.ccf_groups.is_empty());
        assert!(close(evaluate_fta(&g).unwrap().top_probability, 0.1, 1e-12));
        let json2 = r#"{"spec_version":1,"top_id":"top","nodes":{"top":{"kind":"vote","k":2,"inputs":["a","b"]},"a":{"kind":"basic","p":0.1},"b":{"kind":"basic","p":0.1}},"ccf_groups":[{"id":"g","model":"beta_factor","members":["a","b"],"beta":0.1}]}"#;
        let g2: FtaGraph = serde_json::from_str(json2).unwrap();
        assert_eq!(evaluate_fta(&g2).unwrap().ccf_events.len(), 1);
    }

    #[test]
    fn bad_gates_and_groups_are_refused() {
        let base = || {
            vec![
                ("a", basic(0.1)),
                ("b", basic(0.1)),
                ("c", basic(0.2)),
                ("g", or(&["a"])),
            ]
        };
        let with = |top: FtaNodeKind, groups: Vec<CcfGroup>| {
            let mut n = base();
            n.push(("top", top));
            let mut g = graph(n);
            g.ccf_groups = groups;
            evaluate_fta(&g).unwrap_err()
        };
        assert!(with(vote(0, &["a", "b"]), vec![]).starts_with("GATE_REL_FTA_VOTE"));
        assert!(with(vote(3, &["a", "b"]), vec![]).starts_with("GATE_REL_FTA_VOTE"));
        assert!(with(vote(1, &["a", "a"]), vec![]).starts_with("GATE_REL_FTA_VOTE"));
        let inhibit = || FtaNodeKind::Inhibit {
            input: "a".into(),
            condition: "a".into(),
        };
        assert!(with(inhibit(), vec![]).starts_with("GATE_REL_FTA_INHIBIT"));
        let top = || or(&["a", "b", "c"]);
        let bf = CcfModel::BetaFactor;
        assert!(with(top(), vec![group("x", bf, &["a"], 0.1, None, None)]).starts_with("GATE_REL_FTA_CCF_GROUP"));
        assert!(with(top(), vec![group("x", bf, &["a", "g"], 0.1, None, None)]).starts_with("GATE_REL_FTA_CCF_GROUP"));
        assert!(with(top(), vec![group("x", bf, &["a", "a"], 0.1, None, None)]).starts_with("GATE_REL_FTA_CCF_GROUP"));
        assert!(with(
            top(),
            vec![
                group("x", bf, &["a", "b"], 0.1, None, None),
                group("y", bf, &["b", "c"], 0.1, None, None)
            ]
        )
        .starts_with("GATE_REL_FTA_CCF_GROUP"));
        assert!(with(top(), vec![group("x", bf, &["a", "c"], 0.1, None, None)]).starts_with("GATE_REL_FTA_CCF_UNEQUAL"));
        assert!(with(top(), vec![group("x", bf, &["a", "b"], 1.5, None, None)]).starts_with("GATE_REL_FTA_CCF_FACTOR"));
        let mgl = CcfModel::Mgl;
        let mut five = vec![("top", or(&["e1"]))];
        for id in ["e1", "e2", "e3", "e4", "e5"] {
            five.push((id, basic(0.1)));
        }
        let mut g5 = graph(five);
        g5.ccf_groups = vec![group(
            "x",
            mgl,
            &["e1", "e2", "e3", "e4", "e5"],
            0.1,
            Some(0.1),
            Some(0.1),
        )];
        assert!(evaluate_fta(&g5).unwrap_err().starts_with("GATE_REL_FTA_CCF_GROUP"));
        // MGL on 3 members needs γ.
        g5.ccf_groups = vec![group("x", mgl, &["e1", "e2", "e3"], 0.1, None, None)];
        assert!(evaluate_fta(&g5).unwrap_err().starts_with("GATE_REL_FTA_CCF_FACTOR"));
        // A group larger than the cap is refused (no silent loss of the common event).
        let mut big = vec![("top", or(&["m0"]))];
        let ids: Vec<String> = (0..=CCF_MAX_MEMBERS).map(|i| format!("m{i}")).collect();
        for id in &ids {
            big.push((id.as_str(), basic(0.01)));
        }
        let mut gb = graph(big);
        let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
        gb.ccf_groups = vec![group("x", bf, &refs, 0.1, None, None)];
        assert!(evaluate_fta(&gb).unwrap_err().starts_with("GATE_REL_FTA_CCF_GROUP"));
        // Five members are fine under the β-factor model.
        g5.ccf_groups = vec![group("x", bf, &["e1", "e2", "e3", "e4", "e5"], 0.1, None, None)];
        assert_eq!(evaluate_fta(&g5).unwrap().ccf_events.len(), 1);
    }
}
