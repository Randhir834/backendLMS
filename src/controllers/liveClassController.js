const {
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
} = require('../services/liveClassService');
const { notifyStudentsAboutLiveClass, notifyStudentsInCourse } = require('../services/notificationService');

const formatClassTime = (date) =>
  new Date(date).toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
    timeZone: process.env.CLASS_TIMEZONE || 'Asia/Kolkata', timeZoneName: 'short',
  });

// Notify enrolled students (in-app notification + socket event). Never throws.
const notifyCourseStudents = async ({ courseId, title, message, event, payload }) => {
  try {
    await notifyStudentsInCourse({ courseId, title, message });
  } catch (err) {
    console.error('Failed to create live class notifications:', err);
  }
  if (global.io) {
    try {
      const { findStudentsByCourse } = require('../services/enrollmentService');
      const studentIds = await findStudentsByCourse(courseId);
      studentIds.forEach((studentId) => global.io.to(`user-${studentId}`).emit(event, payload));
    } catch (err) {
      console.error(`Failed to emit ${event}:`, err);
    }
  }
};

const getLiveClasses = async (req, res, next) => {
  try {
    // Validate user object
    if (!req.user || !req.user.id || !req.user.role) {
      console.error('[getLiveClasses] Missing or invalid req.user:', req.user);
      return res.status(401).json({ error: 'Authentication required' });
    }

    // If course_id is provided, get classes for that course
    if (req.query.course_id) {
      const classes = await findLiveClassesByCourse(req.query.course_id, {
        excludeCancelled: req.user.role === 'student',
      });
      return res.json({ liveClasses: classes });
    }

    // For students, get upcoming classes they're enrolled in
    if (req.user.role === 'student') {
      const classes = await findUpcomingLiveClasses(req.user.id);
      return res.json({ liveClasses: classes });
    }

    // For instructors, get their live classes
    if (req.user.role === 'instructor') {
      const filters = {};
      if (req.query.status) filters.status = req.query.status;
      if (req.query.course_id) filters.course_id = req.query.course_id;
      if (req.query.search) filters.search = req.query.search;

      const classes = await findLiveClassesByInstructor(req.user.id, filters);
      return res.json({ liveClasses: classes });
    }

    // For admins, get all live classes with filters
    if (req.user.role === 'admin') {
      const filters = {};
      if (req.query.status) filters.status = req.query.status;
      if (req.query.instructor_id) filters.instructor_id = req.query.instructor_id;
      if (req.query.course_id) filters.course_id = req.query.course_id;
      if (req.query.search) filters.search = req.query.search;
      if (req.query.date_from) filters.date_from = req.query.date_from;
      if (req.query.date_to) filters.date_to = req.query.date_to;

      const classes = await findAllLiveClassesForAdmin(filters);
      return res.json({ liveClasses: classes });
    }

    return res.json({ liveClasses: [] });
  } catch (error) {
    console.error('[getLiveClasses] Error:', error.message, error.stack);
    next(error);
  }
};

const getLiveClassById = async (req, res, next) => {
  try {
    const liveClass = await findLiveClassById(req.params.id);
    if (!liveClass) {
      return res.status(404).json({ error: 'Live class not found' });
    }
    res.json({ liveClass });
  } catch (error) {
    next(error);
  }
};

const createLiveClassController = async (req, res, next) => {
  try {
    const { course_id, lesson_id, section_id, title, description, meet_link, scheduled_at, duration_minutes } = req.body;

    // Validate required fields (meet_link is now optional - will use course default if not provided)
    if (!course_id || !title || !scheduled_at) {
      return res.status(400).json({ error: 'course_id, title, and scheduled_at are required' });
    }

    // Validate Google Meet link format if provided
    if (meet_link && !meet_link.includes('meet.google.com')) {
      return res.status(400).json({ error: 'Invalid Google Meet link' });
    }

    // Validate scheduled_at is in the future
    const scheduledDate = new Date(scheduled_at);
    if (scheduledDate <= new Date()) {
      return res.status(400).json({ error: 'Scheduled time must be in the future' });
    }

    const liveClass = await createLiveClass({
      course_id,
      lesson_id: lesson_id || null,
      section_id: section_id || null,
      title,
      description: description || '',
      meet_link: meet_link || null, // Will be populated from course if null
      scheduled_at,
      duration_minutes: duration_minutes || 60,
      created_by: req.user.id,
    });

    // Check if meet_link was successfully populated
    if (!liveClass.meet_link) {
      return res.status(400).json({ 
        error: 'No Google Meet link provided and no default link set for this course. Please provide a meet_link or set a default Google Meet link in the course settings.' 
      });
    }

    res.status(201).json({
      message: 'Live class scheduled successfully',
      liveClass,
    });

    // Send notifications to enrolled students
    try {
      const instructorName = req.user.name || 'Your instructor';
      await notifyStudentsAboutLiveClass({
        courseId: course_id,
        liveClassTitle: title,
        instructorName,
      });
    } catch (notificationError) {
      console.error('Failed to send notifications:', notificationError);
      // Don't fail the request if notifications fail
    }

    // Emit real-time update to enrolled students
    if (global.io) {
      try {
        const { findStudentsByCourse } = require('../services/enrollmentService');
        const studentIds = await findStudentsByCourse(course_id);
        studentIds.forEach(studentId => {
          global.io.to(`user-${studentId}`).emit('live-class-scheduled', {
            liveClassId: liveClass.id,
            title: liveClass.title,
            courseId: course_id,
            scheduledAt: liveClass.scheduled_at,
            meetLink: liveClass.meet_link,
          });
        });
      } catch (err) {
        console.error('Failed to emit live class notification:', err);
      }
    }
  } catch (error) {
    next(error);
  }
};

const updateLiveClass = async (req, res, next) => {
  try {
    const liveClass = await findLiveClassById(req.params.id);
    if (!liveClass) {
      return res.status(404).json({ error: 'Live class not found' });
    }

    // Security: Instructors can only update their own classes, admins can update any
    if (req.user.role === 'instructor' && liveClass.created_by !== req.user.id) {
      return res.status(403).json({ error: 'You can only update classes that you created' });
    }

    if (liveClass.status === 'cancelled') {
      return res.status(400).json({ error: 'This class has been cancelled and can no longer be changed' });
    }

    // Validate Google Meet link if provided
    if (req.body.meet_link && !req.body.meet_link.includes('meet.google.com')) {
      return res.status(400).json({ error: 'Invalid Google Meet link' });
    }

    // Validate scheduled_at is in the future if provided
    if (req.body.scheduled_at) {
      const scheduledDate = new Date(req.body.scheduled_at);
      if (scheduledDate <= new Date()) {
        return res.status(400).json({ error: 'Scheduled time must be in the future' });
      }
    }

    // Rescheduling is only allowed before the class has started
    const isReschedule =
      req.body.scheduled_at &&
      new Date(req.body.scheduled_at).getTime() !== new Date(liveClass.scheduled_at).getTime();
    if (isReschedule && new Date(liveClass.scheduled_at) <= new Date()) {
      return res.status(400).json({ error: 'Classes that have already started cannot be rescheduled' });
    }

    // Status changes go through the dedicated cancel endpoint
    const { status, ...changes } = req.body;
    const updated = await updateLiveClassById(req.params.id, changes);
    res.json({
      message: isReschedule ? 'Live class rescheduled successfully' : 'Live class updated successfully',
      liveClass: updated,
    });

    if (isReschedule) {
      await notifyCourseStudents({
        courseId: liveClass.course_id,
        title: `Live Class Rescheduled: ${updated.title}`,
        message: `"${updated.title}" has been moved from ${formatClassTime(liveClass.scheduled_at)} to ${formatClassTime(updated.scheduled_at)}.`,
        event: 'live-class-updated',
        payload: {
          liveClassId: updated.id,
          title: updated.title,
          courseId: updated.course_id,
          previousScheduledAt: liveClass.scheduled_at,
          scheduledAt: updated.scheduled_at,
          durationMinutes: updated.duration_minutes,
          meetLink: updated.meet_link,
        },
      });
    }
  } catch (error) {
    next(error);
  }
};

const cancelLiveClass = async (req, res, next) => {
  try {
    const liveClass = await findLiveClassById(req.params.id);
    if (!liveClass) {
      return res.status(404).json({ error: 'Live class not found' });
    }

    if (req.user.role === 'instructor' && liveClass.created_by !== req.user.id) {
      return res.status(403).json({ error: 'You can only cancel classes that you created' });
    }

    if (liveClass.status === 'cancelled') {
      return res.status(400).json({ error: 'This class is already cancelled' });
    }

    const classEnd = new Date(liveClass.scheduled_at).getTime() + (liveClass.duration_minutes || 60) * 60000;
    if (liveClass.status === 'completed' || classEnd < Date.now()) {
      return res.status(400).json({ error: 'Completed classes cannot be cancelled' });
    }

    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    const updated = await updateLiveClassById(req.params.id, { status: 'cancelled' });

    res.json({ message: 'Live class cancelled successfully', liveClass: updated });

    await notifyCourseStudents({
      courseId: liveClass.course_id,
      title: `Live Class Cancelled: ${liveClass.title}`,
      message: `"${liveClass.title}" scheduled for ${formatClassTime(liveClass.scheduled_at)} has been cancelled.${reason ? ` Reason: ${reason}` : ''}`,
      event: 'live-class-cancelled',
      payload: {
        liveClassId: liveClass.id,
        title: liveClass.title,
        courseId: liveClass.course_id,
        scheduledAt: liveClass.scheduled_at,
        reason,
      },
    });
  } catch (error) {
    next(error);
  }
};

const deleteLiveClass = async (req, res, next) => {
  try {
    const liveClass = await findLiveClassById(req.params.id);
    if (!liveClass) {
      return res.status(404).json({ error: 'Live class not found' });
    }

    // Security: Instructors can only delete their own classes, admins can delete any
    if (req.user.role === 'instructor' && liveClass.created_by !== req.user.id) {
      return res.status(403).json({ error: 'You can only delete classes that you created' });
    }

    await deleteLiveClassById(req.params.id);
    res.json({ message: 'Live class deleted successfully' });
  } catch (error) {
    next(error);
  }
};

const getCoursesWithLiveClasses = async (req, res, next) => {
  try {
    // Validate user object
    if (!req.user || !req.user.id || !req.user.role) {
      console.error('[getCoursesWithLiveClasses] Missing or invalid req.user:', req.user);
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (req.user.role === 'instructor') {
      const courses = await findCoursesWithLiveClassesByInstructor(req.user.id);
      return res.json({ courses });
    }

    if (req.user.role === 'student') {
      const courses = await findCoursesWithLiveClassesByStudent(req.user.id);
      return res.json({ courses });
    }

    return res.json({ courses: [] });
  } catch (error) {
    console.error('[getCoursesWithLiveClasses] Error:', error.message, error.stack);
    next(error);
  }
};

module.exports = {
  getLiveClasses,
  getLiveClassById,
  createLiveClassController,
  updateLiveClass,
  cancelLiveClass,
  deleteLiveClass,
  getCoursesWithLiveClasses,
};
