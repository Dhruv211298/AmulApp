/* =============================================================================
   amul_mobile_app_emp_category_exclude
   -----------------------------------------------------------------------------
   Per-employee "hide this whole menu category" list for the mobile app sidebar.

   The sidebar menu (app_api/app_menu.php) grants screens via GROUP membership
   (+ the Common group). That is grant-only, so there was no way to hide a menu
   from ONE specific user without affecting everyone in the group. This table is
   a per-user DENY list at the CATEGORY level: one row = "hide every screen in
   this category from this employee". app_menu.php subtracts these categories
   with a NOT IN, so the whole category (heading + its items) disappears for that
   user only. An employee with no rows here sees everything exactly as before.

   Run once on the aml_society database.
   ============================================================================= */

IF NOT EXISTS (
    SELECT 1 FROM sys.objects
    WHERE object_id = OBJECT_ID(N'[aml_society].[dbo].[amul_mobile_app_emp_category_exclude]')
      AND type = N'U'
)
BEGIN
    CREATE TABLE [aml_society].[dbo].[amul_mobile_app_emp_category_exclude] (
        nu_id           INT IDENTITY(1,1) NOT NULL
            CONSTRAINT PK_amul_mobile_app_emp_category_exclude PRIMARY KEY,
        vc_emp_no       VARCHAR(50)  NOT NULL,   -- employee the rule applies to
        nu_category_id  INT          NOT NULL,   -- amul_mobile_app_menu_category.nu_category_id to hide
        nu_status       INT          NOT NULL
            CONSTRAINT DF_amul_mobile_app_emp_category_exclude_status DEFAULT (1), -- 1 = active exclusion
        vc_create_user  VARCHAR(50)  NULL,
        vc_create_ip    VARCHAR(50)  NULL,
        dt_create_date  DATETIME     NULL
            CONSTRAINT DF_amul_mobile_app_emp_category_exclude_date DEFAULT (GETDATE())
    );

    /* One exclusion row per (employee, category). The API replaces an
       employee's whole set on save, but this guards against accidental dupes. */
    CREATE UNIQUE INDEX UX_emp_category_exclude
        ON [aml_society].[dbo].[amul_mobile_app_emp_category_exclude] (vc_emp_no, nu_category_id);
END
GO
