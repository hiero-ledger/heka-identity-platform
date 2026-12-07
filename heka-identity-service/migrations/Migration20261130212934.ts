import { Migration } from '@mikro-orm/migrations';

// The foreign keys and `user.registered_at` as the entities declare them: no `on update cascade` (ids never change)
// and the default timestamp precision.
export class Migration20261130212934 extends Migration {

  override up(): void | Promise<void> {
    this.addSql(`alter table "credential_status_list" drop constraint "credential_status_list_owner_id_foreign";`);

    this.addSql(`alter table "schema" drop constraint "schema_owner_id_foreign";`);
    this.addSql(`alter table "schema" drop constraint "schema_created_by_id_foreign";`);

    this.addSql(`alter table "verification_template" drop constraint "verification_template_owner_id_foreign";`);
    this.addSql(`alter table "verification_template" drop constraint "verification_template_schema_id_foreign";`);

    this.addSql(`alter table "schema_registration" drop constraint "schema_registration_schema_id_foreign";`);

    this.addSql(`alter table "schema_field" drop constraint "schema_field_schema_id_foreign";`);

    this.addSql(`alter table "verification_template_field" drop constraint "verification_template_field_schema_field_id_foreign";`);
    this.addSql(`alter table "verification_template_field" drop constraint "verification_template_field_template_id_foreign";`);

    this.addSql(`alter table "issuance_template" drop constraint "issuance_template_owner_id_foreign";`);
    this.addSql(`alter table "issuance_template" drop constraint "issuance_template_schema_id_foreign";`);

    this.addSql(`alter table "issuance_template_field" drop constraint "issuance_template_field_schema_field_id_foreign";`);
    this.addSql(`alter table "issuance_template_field" drop constraint "issuance_template_field_template_id_foreign";`);

    this.addSql(`alter table "user" alter column "registered_at" type timestamptz using ("registered_at"::timestamptz);`);

    this.addSql(`alter table "credential_status_list" add constraint "credential_status_list_owner_id_foreign" foreign key ("owner_id") references "user" ("id");`);

    this.addSql(`alter table "schema" add constraint "schema_owner_id_foreign" foreign key ("owner_id") references "wallet" ("id");`);
    this.addSql(`alter table "schema" add constraint "schema_created_by_id_foreign" foreign key ("created_by_id") references "user" ("id");`);

    this.addSql(`alter table "verification_template" add constraint "verification_template_owner_id_foreign" foreign key ("owner_id") references "user" ("id");`);
    this.addSql(`alter table "verification_template" add constraint "verification_template_schema_id_foreign" foreign key ("schema_id") references "schema" ("id");`);

    this.addSql(`alter table "schema_registration" add constraint "schema_registration_schema_id_foreign" foreign key ("schema_id") references "schema" ("id");`);

    this.addSql(`alter table "schema_field" add constraint "schema_field_schema_id_foreign" foreign key ("schema_id") references "schema" ("id");`);

    this.addSql(`alter table "verification_template_field" add constraint "verification_template_field_schema_field_id_foreign" foreign key ("schema_field_id") references "schema_field" ("id");`);
    this.addSql(`alter table "verification_template_field" add constraint "verification_template_field_template_id_foreign" foreign key ("template_id") references "verification_template" ("id");`);

    this.addSql(`alter table "issuance_template" add constraint "issuance_template_owner_id_foreign" foreign key ("owner_id") references "user" ("id");`);
    this.addSql(`alter table "issuance_template" add constraint "issuance_template_schema_id_foreign" foreign key ("schema_id") references "schema" ("id");`);

    this.addSql(`alter table "issuance_template_field" add constraint "issuance_template_field_schema_field_id_foreign" foreign key ("schema_field_id") references "schema_field" ("id");`);
    this.addSql(`alter table "issuance_template_field" add constraint "issuance_template_field_template_id_foreign" foreign key ("template_id") references "issuance_template" ("id");`);
  }

  override down(): void | Promise<void> {
    this.addSql(`alter table "credential_status_list" drop constraint "credential_status_list_owner_id_foreign";`);

    this.addSql(`alter table "issuance_template" drop constraint "issuance_template_owner_id_foreign";`);
    this.addSql(`alter table "issuance_template" drop constraint "issuance_template_schema_id_foreign";`);

    this.addSql(`alter table "issuance_template_field" drop constraint "issuance_template_field_template_id_foreign";`);
    this.addSql(`alter table "issuance_template_field" drop constraint "issuance_template_field_schema_field_id_foreign";`);

    this.addSql(`alter table "schema" drop constraint "schema_owner_id_foreign";`);
    this.addSql(`alter table "schema" drop constraint "schema_created_by_id_foreign";`);

    this.addSql(`alter table "schema_field" drop constraint "schema_field_schema_id_foreign";`);

    this.addSql(`alter table "schema_registration" drop constraint "schema_registration_schema_id_foreign";`);

    this.addSql(`alter table "verification_template" drop constraint "verification_template_owner_id_foreign";`);
    this.addSql(`alter table "verification_template" drop constraint "verification_template_schema_id_foreign";`);

    this.addSql(`alter table "verification_template_field" drop constraint "verification_template_field_template_id_foreign";`);
    this.addSql(`alter table "verification_template_field" drop constraint "verification_template_field_schema_field_id_foreign";`);

    this.addSql(`alter table "credential_status_list" add constraint "credential_status_list_owner_id_foreign" foreign key ("owner_id") references "user" ("id") on update cascade;`);

    this.addSql(`alter table "issuance_template" add constraint "issuance_template_owner_id_foreign" foreign key ("owner_id") references "user" ("id") on update cascade;`);
    this.addSql(`alter table "issuance_template" add constraint "issuance_template_schema_id_foreign" foreign key ("schema_id") references "schema" ("id") on update cascade;`);

    this.addSql(`alter table "issuance_template_field" add constraint "issuance_template_field_template_id_foreign" foreign key ("template_id") references "issuance_template" ("id") on update cascade;`);
    this.addSql(`alter table "issuance_template_field" add constraint "issuance_template_field_schema_field_id_foreign" foreign key ("schema_field_id") references "schema_field" ("id") on update cascade;`);

    this.addSql(`alter table "schema" add constraint "schema_owner_id_foreign" foreign key ("owner_id") references "wallet" ("id") on update cascade;`);
    this.addSql(`alter table "schema" add constraint "schema_created_by_id_foreign" foreign key ("created_by_id") references "user" ("id") on update cascade;`);

    this.addSql(`alter table "schema_field" add constraint "schema_field_schema_id_foreign" foreign key ("schema_id") references "schema" ("id") on update cascade;`);

    this.addSql(`alter table "schema_registration" add constraint "schema_registration_schema_id_foreign" foreign key ("schema_id") references "schema" ("id") on update cascade;`);

    this.addSql(`alter table "user" alter column "registered_at" type timestamptz(0) using ("registered_at"::timestamptz(0));`);

    this.addSql(`alter table "verification_template" add constraint "verification_template_owner_id_foreign" foreign key ("owner_id") references "user" ("id") on update cascade;`);
    this.addSql(`alter table "verification_template" add constraint "verification_template_schema_id_foreign" foreign key ("schema_id") references "schema" ("id") on update cascade;`);

    this.addSql(`alter table "verification_template_field" add constraint "verification_template_field_template_id_foreign" foreign key ("template_id") references "verification_template" ("id") on update cascade;`);
    this.addSql(`alter table "verification_template_field" add constraint "verification_template_field_schema_field_id_foreign" foreign key ("schema_field_id") references "schema_field" ("id") on update cascade;`);
  }

}
