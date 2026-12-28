-- A firm whose size could not be confirmed may fill a place that the solo and team firms left empty.
-- Its place in the group says so, instead of pretending it is one of the two types.
alter table group_member drop constraint group_member_slot_check;
alter table group_member add constraint group_member_slot_check
  check (slot in ('solo', 'small_team', 'not_confirmed'));
