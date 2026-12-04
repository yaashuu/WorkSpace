import { connectDatabase, disconnectDatabase } from '../config/database';
import { User } from '../models/User';
import { EmployeeProfile } from '../models/EmployeeProfile';
import {
  generateNextEmployeeCode,
  syncEmployeeCodeCounterFloor,
} from '../utils/employeeCode';

export interface Phase1MigrationResult {
  usersMigratedToEmployee: number;
  usersWithMustChangePasswordInitialized: number;
  profilesCreated: number;
  profilesAlreadyExisting: number;
  totalUsers: number;
  totalEmployeeProfiles: number;
}

/**
 * Idempotent Phase 1 migration:
 * 1. Converts legacy `globalRole: 'USER'` records to `'EMPLOYEE'` (preserving ADMINs, IDs, password hashes, and projects).
 * 2. Initializes `mustChangePassword: false` on existing users missing the field so they are not locked out.
 * 3. Creates `EmployeeProfile` records with unique employee codes for non-ADMIN users who do not yet have one.
 * 4. Does NOT automatically infer `MANAGER` from old project assignments and does NOT delete any records.
 */
export const runPhase1Migration = async (): Promise<Phase1MigrationResult> => {
  // 1. Migrate legacy 'USER' role -> 'EMPLOYEE' using raw collection driver to bypass enum casting
  const roleMigrationRes = await User.collection.updateMany(
    { globalRole: 'USER' },
    { $set: { globalRole: 'EMPLOYEE' } }
  );

  // 2. Ensure existing users without mustChangePassword default to false
  const pwdFlagRes = await User.collection.updateMany(
    { mustChangePassword: { $exists: false } },
    { $set: { mustChangePassword: false } }
  );

  // 3. Ensure Counter floor is synchronized with any pre-existing EmployeeProfiles
  await syncEmployeeCodeCounterFloor();

  // 4. Create missing EmployeeProfile records for eligible non-ADMIN users
  const nonAdminUsers = await User.find({
    globalRole: { $in: ['EMPLOYEE', 'MANAGER', 'HR_MANAGER'] },
  }).sort({ createdAt: 1, _id: 1 });

  let profilesCreated = 0;
  let profilesAlreadyExisting = 0;

  for (const user of nonAdminUsers) {
    const existingProfile = await EmployeeProfile.findOne({ userId: user._id });
    if (existingProfile) {
      profilesAlreadyExisting++;
      continue;
    }

    const employeeCode = await generateNextEmployeeCode();
    await EmployeeProfile.create({
      userId: user._id,
      employeeCode,
      reportingManagerId: null,
      joiningDate: user.createdAt ?? new Date(),
      employmentStatus: user.isActive ? 'ACTIVE' : 'INACTIVE',
      employmentType: 'FULL_TIME',
    });
    profilesCreated++;
  }

  const [totalUsers, totalEmployeeProfiles] = await Promise.all([
    User.countDocuments(),
    EmployeeProfile.countDocuments(),
  ]);

  return {
    usersMigratedToEmployee: roleMigrationRes.modifiedCount,
    usersWithMustChangePasswordInitialized: pwdFlagRes.modifiedCount,
    profilesCreated,
    profilesAlreadyExisting,
    totalUsers,
    totalEmployeeProfiles,
  };
};

const main = async () => {
  console.log('🚀 Starting WorkSpace Phase 1 Database Migration...');
  await connectDatabase();
  try {
    const result = await runPhase1Migration();
    console.log('\n✅ Phase 1 Migration Completed Successfully:');
    console.log(`   - Legacy USER -> EMPLOYEE migrated : ${result.usersMigratedToEmployee}`);
    console.log(`   - mustChangePassword initialized   : ${result.usersWithMustChangePasswordInitialized}`);
    console.log(`   - EmployeeProfiles created         : ${result.profilesCreated}`);
    console.log(`   - EmployeeProfiles preserved       : ${result.profilesAlreadyExisting}`);
    console.log(`   - Total Users in DB                : ${result.totalUsers}`);
    console.log(`   - Total EmployeeProfiles in DB     : ${result.totalEmployeeProfiles}\n`);
  } finally {
    await disconnectDatabase().catch(() => {});
  }
};

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Phase 1 migration failed:', err);
      process.exit(1);
    });
}
