const { query } = require('../config/database');

const findLiveClassesByCourse = async (courseId, { excludeCancelled = false } = {}) => {
  const result = await query(
    `SELECT lc.*, u.name AS created_by_name, u.email AS created_by_email
     FROM live_classes lc
     JOIN users u ON lc.created_by = u.id
     WHERE lc.course_id = $1 ${excludeCancelled ? "AND lc.status <> 'cancelled'" : ''}
     ORDER BY lc.scheduled_at ASC`,
    [courseId]
  );
  return result.rows;
};

const findUpcomingLiveClasses = async (studentId) => {
  try {
    const result = await query(
      `SELECT lc.*, c.title AS course_title, c.thumbnail_url, u.name AS instructor_name
       FROM live_classes lc
       JOIN enrollments e ON lc.course_id = e.course_id
       JOIN courses c ON lc.course_id = c.id
       LEFT JOIN users u ON lc.created_by = u.id
       WHERE e.user_id = $1 AND lc.status IN ('scheduled', 'ongoing')
         AND lc.duration_minutes > 0
         AND lc.scheduled_at + lc.duration_minutes * INTERVAL '1 minute' >= NOW()
       ORDER BY lc.scheduled_at ASC`,
      [studentId]
    );
    return result.rows;
  } catch (error) {
    console.error('[findUpcomingLiveClasses] Database error:', error.message);
    throw error;
  }
};

const findLiveClassById = async (id) => {
  const result = await query(
    `SELECT lc.*, u.name AS created_by_name, u.email AS created_by_email
     FROM live_classes lc
     JOIN users u ON lc.created_by = u.id
     WHERE lc.id = $1`,
    [id]
  );
  return result.rows[0] || null;
};

const findLiveClassesByInstructor = async (instructorId, filters = {}) => {
  const { status, course_id, search } = filters;
  
  // Changed to filter by created_by (instructor who created the class)
  // instead of course_instructors (all instructors teaching the course)
  let sql = `
    SELECT lc.*, c.title AS course_title, c.thumbnail_url, u.name AS created_by_name
    FROM live_classes lc
    JOIN courses c ON lc.course_id = c.id
    JOIN users u ON lc.created_by = u.id
    WHERE lc.created_by = $1
  `;
  
  const params = [instructorId];
  let paramIdx = 2;

  if (status) {
    sql += ` AND lc.status = $${paramIdx}`;
    params.push(status);
    paramIdx++;
  }

  if (course_id) {
    sql += ` AND lc.course_id = $${paramIdx}`;
    params.push(course_id);
    paramIdx++;
  }

  if (search) {
    sql += ` AND (LOWER(lc.title) LIKE $${paramIdx} OR LOWER(c.title) LIKE $${paramIdx})`;
    params.push(`%${search.toLowerCase()}%`);
    paramIdx++;
  }

  sql += ` ORDER BY lc.scheduled_at DESC`;

  const result = await query(sql, params);
  return result.rows;
};

const createLiveClass = async ({ course_id, lesson_id, section_id, title, description, meet_link, scheduled_at, duration_minutes, created_by }) => {
  // If no meet_link is provided, fetch the course's default Google Meet link
  let finalMeetLink = meet_link;
  
  if (!finalMeetLink) {
    const courseResult = await query(
      'SELECT google_meet_link FROM courses WHERE id = $1',
      [course_id]
    );
    
    if (courseResult.rows[0]?.google_meet_link) {
      finalMeetLink = courseResult.rows[0].google_meet_link;
    }
  }
  
  const result = await query(
    `INSERT INTO live_classes (course_id, lesson_id, section_id, title, description, meet_link, scheduled_at, duration_minutes, created_by) 
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) 
     RETURNING *`,
    [course_id, lesson_id, section_id, title, description, finalMeetLink, scheduled_at, duration_minutes, created_by]
  );
  return result.rows[0];
};

const updateLiveClassById = async (id, data) => {
  const fields = [];
  const params = [];
  let paramIdx = 1;

  const allowedFields = ['title', 'description', 'meet_link', 'scheduled_at', 'duration_minutes', 'status', 'lesson_id', 'section_id'];

  for (const field of allowedFields) {
    if (data[field] !== undefined) {
      fields.push(`${field} = $${paramIdx}`);
      params.push(data[field]);
      paramIdx++;
    }
  }

  if (fields.length === 0) {
    return findLiveClassById(id);
  }

  fields.push(`updated_at = NOW()`);
  params.push(id);

  const result = await query(
    `UPDATE live_classes SET ${fields.join(', ')} WHERE id = $${paramIdx} RETURNING *`,
    params
  );
  return result.rows[0];
};

const deleteLiveClassById = async (id) => {
  await query('DELETE FROM live_classes WHERE id = $1', [id]);
};

// Get courses with their live classes for instructors
const findCoursesWithLiveClassesByInstructor = async (instructorId) => {
  const result = await query(
    `SELECT 
      c.id AS course_id,
      c.title AS course_title,
      c.description AS course_description,
      c.thumbnail_url,
      c.status AS course_status,
      (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS enrollment_count,
      COALESCE(
        json_agg(
          json_build_object(
            'id', lc.id,
            'title', lc.title,
            'description', lc.description,
            'meet_link', lc.meet_link,
            'scheduled_at', lc.scheduled_at,
            'duration_minutes', lc.duration_minutes,
            'status', lc.status,
            'created_at', lc.created_at
          ) ORDER BY lc.scheduled_at DESC
        ) FILTER (WHERE lc.id IS NOT NULL),
        '[]'
      ) AS live_classes
    FROM courses c
    INNER JOIN course_instructors ci ON ci.course_id = c.id
    LEFT JOIN live_classes lc ON lc.course_id = c.id AND lc.created_by = $1
    WHERE ci.instructor_id = $1
    GROUP BY c.id
    ORDER BY c.created_at DESC`,
    [instructorId]
  );
  return result.rows;
};

// Get enrolled courses with their live classes for students
const findCoursesWithLiveClassesByStudent = async (studentId) => {
  try {
    const result = await query(
      `SELECT 
        c.id AS course_id,
        c.title AS course_title,
        c.description AS course_description,
        c.thumbnail_url,
        e.progress,
        e.status AS enrollment_status,
        COALESCE(
          json_agg(
            json_build_object(
              'id', lc.id,
              'title', lc.title,
              'description', lc.description,
              'meet_link', lc.meet_link,
              'scheduled_at', lc.scheduled_at,
              'duration_minutes', lc.duration_minutes,
              'status', lc.status,
              'instructor_name', u.name,
              'created_at', lc.created_at
            ) ORDER BY lc.scheduled_at ASC
          ) FILTER (WHERE lc.id IS NOT NULL AND lc.status IN ('scheduled', 'ongoing')
            AND lc.duration_minutes > 0
            AND lc.scheduled_at + lc.duration_minutes * INTERVAL '1 minute' >= NOW()),
          '[]'
        ) AS live_classes
      FROM enrollments e
      INNER JOIN courses c ON e.course_id = c.id
      LEFT JOIN live_classes lc ON lc.course_id = c.id
      LEFT JOIN users u ON lc.created_by = u.id
      WHERE e.user_id = $1 AND e.status = 'active'
      GROUP BY c.id, e.progress, e.status
      ORDER BY c.title ASC`,
      [studentId]
    );
    return result.rows;
  } catch (error) {
    console.error('[findCoursesWithLiveClassesByStudent] Database error:', error.message);
    throw error;
  }
};

// Get all live classes for admin with optional filters
const findAllLiveClassesForAdmin = async (filters = {}) => {
  const { status, instructor_id, course_id, search, date_from, date_to } = filters;
  
  let sql = `
    SELECT lc.*, 
           c.title AS course_title, 
           c.thumbnail_url, 
           u.name AS instructor_name,
           u.id AS instructor_id
    FROM live_classes lc
    JOIN courses c ON lc.course_id = c.id
    LEFT JOIN users u ON lc.created_by = u.id
    WHERE 1=1
  `;
  
  const params = [];
  let paramIdx = 1;

  if (status) {
    sql += ` AND lc.status = $${paramIdx}`;
    params.push(status);
    paramIdx++;
  }

  if (instructor_id) {
    sql += ` AND lc.created_by = $${paramIdx}`;
    params.push(instructor_id);
    paramIdx++;
  }

  if (course_id) {
    sql += ` AND lc.course_id = $${paramIdx}`;
    params.push(course_id);
    paramIdx++;
  }

  if (search) {
    sql += ` AND (LOWER(lc.title) LIKE $${paramIdx} OR LOWER(c.title) LIKE $${paramIdx} OR LOWER(u.name) LIKE $${paramIdx})`;
    params.push(`%${search.toLowerCase()}%`);
    paramIdx++;
  }

  if (date_from) {
    sql += ` AND lc.scheduled_at >= $${paramIdx}`;
    params.push(date_from);
    paramIdx++;
  }

  if (date_to) {
    sql += ` AND lc.scheduled_at <= $${paramIdx}`;
    params.push(date_to);
    paramIdx++;
  }

  sql += ` ORDER BY lc.scheduled_at DESC`;

  const result = await query(sql, params);
  return result.rows;
};

module.exports = {
  findLiveClassesByCourse,
  findUpcomingLiveClasses,
  findLiveClassById,
  findLiveClassesByInstructor,
  createLiveClass,
  updateLiveClassById,
  deleteLiveClassById,
  findCoursesWithLiveClassesByInstructor,
  findCoursesWithLiveClassesByStudent,
  findAllLiveClassesForAdmin,
};
