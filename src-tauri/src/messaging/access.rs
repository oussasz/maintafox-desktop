//! Who takes part in which conversation: the only way messaging reads conversations.
//!
//! A person takes part in a conversation when a participant row names them, a team they are
//! assigned to today (`personnel_team_assignments` in force, team not deleted, through
//! `user_accounts.personnel_id`), or an active messaging group they belong to today. A group member
//! is a person, a team (its members today) or an organisation unit (the people whose main unit is
//! that unit or one below it). Membership is resolved when read: someone who joins a team sees its
//! conversations, someone who leaves it no longer does.

use sea_orm::{ConnectionTrait, DbBackend, Statement};

use crate::errors::AppResult;

/// Common table expressions of the reader, bound with the reader's user id once (first `?`):
/// - `me(user_id, personnel_id, entity_id)`;
/// - `my_teams(team_id)`: teams the reader is assigned to today;
/// - `my_nodes(id)`: the reader's main organisation unit and every unit above it;
/// - `my_groups(msg_group_id)`: active groups the reader belongs to today;
/// - `my_threads(thread_id)`: conversations the reader takes part in (may repeat a thread).
pub const READER_CTE: &str = "WITH RECURSIVE \
    me(user_id, personnel_id, entity_id) AS ( \
      SELECT ua.id, ua.personnel_id, p.primary_entity_id FROM user_accounts ua \
        LEFT JOIN personnel p ON p.id = ua.personnel_id WHERE ua.id = ?), \
    my_teams(team_id) AS ( \
      SELECT pta.team_id FROM personnel_team_assignments pta \
        JOIN me ON me.personnel_id IS NOT NULL AND pta.personnel_id = me.personnel_id \
        JOIN teams tm ON tm.id = pta.team_id AND tm.deleted_at IS NULL \
       WHERE (pta.valid_from IS NULL OR date(pta.valid_from) <= date('now')) \
         AND (pta.valid_to IS NULL OR date(pta.valid_to) >= date('now'))), \
    my_nodes(id) AS ( \
      SELECT entity_id FROM me WHERE entity_id IS NOT NULL \
      UNION SELECT n.parent_id FROM org_nodes n JOIN my_nodes m ON n.id = m.id WHERE n.parent_id IS NOT NULL), \
    my_groups(msg_group_id) AS ( \
      SELECT gm.msg_group_id FROM msg_group_members gm \
        JOIN msg_groups g ON g.id = gm.msg_group_id AND g.is_active = 1 \
       WHERE gm.removed_at IS NULL AND ( \
             (gm.member_kind = 'user' AND gm.user_id = (SELECT user_id FROM me)) \
          OR (gm.member_kind = 'team' AND gm.team_id IN (SELECT team_id FROM my_teams)) \
          OR (gm.member_kind = 'org_node' AND gm.org_node_id IN (SELECT id FROM my_nodes)))), \
    my_threads(thread_id) AS ( \
      SELECT tp.thread_id FROM msg_thread_participants tp \
       WHERE (tp.participant_kind = 'user' AND tp.user_id = (SELECT user_id FROM me)) \
          OR (tp.participant_kind = 'team' AND tp.team_id IN (SELECT team_id FROM my_teams)) \
          OR (tp.participant_kind = 'msg_group' AND tp.msg_group_id IN (SELECT msg_group_id FROM my_groups))) ";

/// The reader takes part in the conversation `thread_id`.
pub async fn takes_part(conn: &impl ConnectionTrait, reader_id: i64, thread_id: i64) -> AppResult<bool> {
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{READER_CTE} SELECT 1 AS ok FROM my_threads WHERE thread_id = ? LIMIT 1"),
            [reader_id.into(), thread_id.into()],
        ))
        .await?
        .is_some())
}

/// `user_id` took part in `thread_id` at the time `at` (RFC 3339), for a row received by
/// synchronisation (`messaging::sync_check`): named in it, in a team named in it through an
/// assignment in force on that day, or a member of a group named in it not removed before then
/// (a group deactivated since still counts: its rows may arrive late). A group member by
/// organisation unit is judged on the person's main unit today (units are not historised).
pub async fn took_part_at(conn: &impl ConnectionTrait, user_id: i64, thread_id: i64, at: &str) -> AppResult<bool> {
    const SQL: &str = "WITH RECURSIVE \
        me(user_id, personnel_id, entity_id) AS ( \
          SELECT ua.id, ua.personnel_id, p.primary_entity_id FROM user_accounts ua \
            LEFT JOIN personnel p ON p.id = ua.personnel_id WHERE ua.id = ?1), \
        my_teams(team_id) AS ( \
          SELECT pta.team_id FROM personnel_team_assignments pta \
            JOIN me ON me.personnel_id IS NOT NULL AND pta.personnel_id = me.personnel_id \
           WHERE (pta.valid_from IS NULL OR date(pta.valid_from) <= date(?2)) \
             AND (pta.valid_to IS NULL OR date(pta.valid_to) >= date(?2))), \
        my_nodes(id) AS ( \
          SELECT entity_id FROM me WHERE entity_id IS NOT NULL \
          UNION SELECT n.parent_id FROM org_nodes n JOIN my_nodes m ON n.id = m.id WHERE n.parent_id IS NOT NULL), \
        my_groups(msg_group_id) AS ( \
          SELECT gm.msg_group_id FROM msg_group_members gm \
           WHERE (gm.removed_at IS NULL OR gm.removed_at > ?2) AND ( \
                 (gm.member_kind = 'user' AND gm.user_id = ?1) \
              OR (gm.member_kind = 'team' AND gm.team_id IN (SELECT team_id FROM my_teams)) \
              OR (gm.member_kind = 'org_node' AND gm.org_node_id IN (SELECT id FROM my_nodes)))) \
        SELECT 1 AS ok FROM msg_thread_participants tp \
         WHERE tp.thread_id = ?3 AND ( \
               (tp.participant_kind = 'user' AND tp.user_id = ?1) \
            OR (tp.participant_kind = 'team' AND tp.team_id IN (SELECT team_id FROM my_teams)) \
            OR (tp.participant_kind = 'msg_group' AND tp.msg_group_id IN (SELECT msg_group_id FROM my_groups))) \
         LIMIT 1";
    Ok(conn
        .query_one(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            SQL,
            [user_id.into(), at.into(), thread_id.into()],
        ))
        .await?
        .is_some())
}

/// The thread exists and the reader takes part; the refusal does not tell a conversation the
/// reader may not see from one that does not exist.
pub async fn ensure_takes_part(conn: &impl ConnectionTrait, reader_id: i64, thread_id: i64) -> AppResult<()> {
    if takes_part(conn, reader_id, thread_id).await? {
        Ok(())
    } else {
        Err(super::refuse(super::ERR_THREAD_NOT_FOUND, "conversation not found"))
    }
}

/// `user_id` may use messaging now: an active account holding `msg.use` plant-wide through a
/// permanent role in force, or a plant administrator (the rule the received rows are judged by,
/// `messaging::sync_check`).
pub async fn may_use(conn: &impl ConnectionTrait, user_id: i64) -> AppResult<bool> {
    crate::sync::grant_check::holds(conn, user_id, crate::rbac::permissions::MSG_USE).await
}

/// Every person who takes part in `thread_id` today (named, through a team or a group), for the
/// unread notification and the participant count.
pub async fn thread_people(conn: &impl ConnectionTrait, thread_id: i64) -> AppResult<Vec<i64>> {
    let rows = conn
        .query_all(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            format!("{PEOPLE_OF_THREAD_SQL} ORDER BY 1"),
            [thread_id.into()],
        ))
        .await?;
    rows.iter()
        .map(|r| r.try_get::<i64>("", "user_id"))
        .collect::<Result<Vec<_>, _>>()
        .map_err(Into::into)
}

/// Active accounts taking part in the thread bound as the only `?` (column `user_id`, distinct).
const PEOPLE_OF_THREAD_SQL: &str = "WITH RECURSIVE \
    parts AS (SELECT * FROM msg_thread_participants WHERE thread_id = ?), \
    team_people(user_id) AS ( \
      SELECT ua.id FROM personnel_team_assignments pta \
        JOIN user_accounts ua ON ua.personnel_id = pta.personnel_id \
        JOIN teams tm ON tm.id = pta.team_id AND tm.deleted_at IS NULL \
       WHERE pta.team_id IN (SELECT team_id FROM parts WHERE participant_kind = 'team' \
                             UNION SELECT gm.team_id FROM msg_group_members gm \
                               JOIN msg_groups g ON g.id = gm.msg_group_id AND g.is_active = 1 \
                              WHERE gm.removed_at IS NULL AND gm.member_kind = 'team' \
                                AND gm.msg_group_id IN (SELECT msg_group_id FROM parts WHERE participant_kind = 'msg_group')) \
         AND (pta.valid_from IS NULL OR date(pta.valid_from) <= date('now')) \
         AND (pta.valid_to IS NULL OR date(pta.valid_to) >= date('now'))), \
    group_nodes(id) AS ( \
      SELECT gm.org_node_id FROM msg_group_members gm \
        JOIN msg_groups g ON g.id = gm.msg_group_id AND g.is_active = 1 \
       WHERE gm.removed_at IS NULL AND gm.member_kind = 'org_node' AND gm.org_node_id IS NOT NULL \
         AND gm.msg_group_id IN (SELECT msg_group_id FROM parts WHERE participant_kind = 'msg_group') \
      UNION SELECT n.id FROM org_nodes n JOIN group_nodes g ON n.parent_id = g.id), \
    everyone(user_id) AS ( \
      SELECT user_id FROM parts WHERE participant_kind = 'user' AND user_id IS NOT NULL \
      UNION SELECT user_id FROM team_people \
      UNION SELECT gm.user_id FROM msg_group_members gm \
        JOIN msg_groups g ON g.id = gm.msg_group_id AND g.is_active = 1 \
       WHERE gm.removed_at IS NULL AND gm.member_kind = 'user' AND gm.user_id IS NOT NULL \
         AND gm.msg_group_id IN (SELECT msg_group_id FROM parts WHERE participant_kind = 'msg_group') \
      UNION SELECT ua.id FROM user_accounts ua JOIN personnel p ON p.id = ua.personnel_id \
       WHERE p.primary_entity_id IN (SELECT id FROM group_nodes)) \
    SELECT DISTINCT e.user_id FROM everyone e \
      JOIN user_accounts ua ON ua.id = e.user_id AND ua.is_active = 1 AND ua.deleted_at IS NULL";
